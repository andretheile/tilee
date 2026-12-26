//! Sending a proposal to the gallery and merging it there, which an administrator does, and what is tidied up at the
//! gallery after that.

use std::sync::Arc;
use std::time::Duration;

use tilee_check::Problem;
use tilee_kit::{Answer, Refusal, aside};
use tilee_net::{Pull, RepositoryFailure};
use tokio::time::timeout;

use super::Proposals;
use super::change::{Changes, NotSent, branch};
use super::folder::judge;
use super::looks::{self, ChangedLook};
use super::stored::{Failure, Files, Proposal, State, Thing};

/// So long all of a send may take: less than the time after which another one may begin ([`super::stored::LEASE`]).
const PATIENCE: Duration = Duration::from_mins(3);

/// What came to be at the gallery.
struct Sent {
    pull: u32,
    replaces: Option<u32>,
}

impl Proposals {
    /// Sends a proposal that waits. It is judged again, by the rules of now, and refused when it is not as it has to be.
    /// When the gallery does not get it, it waits again. A send that broke off is gone on with by the next one.
    pub async fn send(self: &Arc<Self>, id: String) -> Answer<Proposal> {
        let this = Arc::clone(self);
        self.to_its_end(async move { this.send_now(&id).await }).await
    }

    async fn send_now(self: &Arc<Self>, id: &str) -> Answer<Proposal> {
        let claimed = id.to_owned();
        let claim = self.change(move |stored| {
            let proposal = stored.claim(&claimed)?;
            // Its account or its entry went while an earlier send of it broke off.
            let is_there = proposal.account.is_some() && proposal.entry.is_some() || stored.back(&claimed, None)?;
            Ok((is_there.then(|| stored.files(&claimed)).transpose()?, proposal))
        });
        let (files, proposal) = claim.await?;
        self.changed(proposal.told.of, proposal.account.as_ref());
        let Some(files) = files else { return Err(super::stored::unknown()) };
        let (files, problems) = {
            let (of, name, project) = (proposal.told.of, proposal.told.name.clone(), proposal.project.as_ref().map(|project| project.name.clone()));
            let judged = aside(move || {
                let problems = match of {
                    Thing::Tile => judge(&name, &files.files, project.as_deref().map(|project| (project, &*files.project))),
                    Thing::Look => looks::judge(&files.files),
                };
                Ok((files, problems))
            });
            judged.await?
        };
        if !problems.is_empty() {
            return self.refused(&proposal, problems).await;
        }
        let limit = self.kit.tuning.wait("gallery-send", PATIENCE);
        let took_too_long = |_| Err(NotSent::Failed(RepositoryFailure { code: "send_time", status: None, detail: PATIENCE.as_secs().to_string() }));
        match timeout(limit, self.to_gallery(&proposal, &files)).await.unwrap_or_else(took_too_long) {
            Ok(sent) => self.sent(&proposal, sent).await,
            Err(NotSent::Refused(problem)) => self.refused(&proposal, vec![*problem]).await,
            Err(NotSent::Failed(failure)) => self.not_sent(proposal, failure).await,
        }
    }

    async fn to_gallery(&self, proposal: &Proposal, files: &Files) -> Result<Sent, NotSent> {
        let (main, host) = (self.repository.main().await?, self.kit.settings.origin.host());
        if proposal.told.of == Thing::Look {
            let change = ChangedLook::of(proposal, files, &main).await?;
            return Ok(Sent { pull: change.propose(&main, host).await?, replaces: change.replaces });
        }
        let changes = Changes::of(proposal, files, &main).await?;
        Ok(Sent { pull: changes.propose(&main, host).await?, replaces: changes.replaces })
    }

    async fn sent(&self, proposal: &Proposal, Sent { pull, replaces }: Sent) -> Answer<Proposal> {
        let (id, branch) = (proposal.told.id.clone(), branch(proposal));
        self.kit.log.info("gallery.proposal-sent", &[("proposal", &id), ("pull", &pull)]);
        let now = self.change(move |stored| {
            stored.sent(&id, replaces, (&branch, pull))?;
            Ok((stored.one(&id)?, stored.sent_before(&stored.one(&id)?)?))
        });
        let (now, before) = now.await?;
        self.app_works(None).await?;
        for replaced in before {
            self.close(&replaced, &proposal.told.id).await?;
        }
        self.changed(proposal.told.of, proposal.account.as_ref());
        Ok(now)
    }

    async fn refused(&self, proposal: &Proposal, problems: Vec<Problem>) -> Answer<Proposal> {
        let id = proposal.told.id.clone();
        self.kit.log.info("gallery.proposal-refused", &[("proposal", &id), ("first", &format_args!("{:?}", problems[0].reason))]);
        let now = self.change(move |stored| {
            stored.refuse(&id, &problems)?;
            stored.one(&id)
        });
        let now = now.await?;
        self.changed(proposal.told.of, proposal.account.as_ref());
        Ok(now)
    }

    async fn not_sent(&self, proposal: Proposal, failure: RepositoryFailure) -> Answer<Proposal> {
        let id = proposal.told.id.clone();
        self.kit.log.info("gallery.proposal-not-sent", &[("proposal", &id), ("why", &failure)]);
        let (of, account, failure) = (proposal.told.of, proposal.account.clone(), self.failed(failure).await?);
        let kept = failure.clone();
        let now = self.change(move |stored| if stored.back(&id, Some(&kept))? { stored.one(&id) } else { Ok(proposal) });
        let now = now.await?;
        self.changed(of, account.as_ref());
        Err(not_done("send_failed", &failure, &now))
    }

    /// Has the gallery take what was sent.
    pub async fn merge(self: &Arc<Self>, id: String) -> Answer<Proposal> {
        let this = Arc::clone(self);
        self.to_its_end(async move { this.merge_now(id).await }).await
    }

    async fn merge_now(self: &Arc<Self>, id: String) -> Answer<Proposal> {
        let asked = id.clone();
        let proposal = self.look(move |stored| stored.one(&asked)).await?;
        let Some(pull) = proposal.pull.filter(|_| proposal.told.state == State::Sent) else {
            return Err(Refusal::conflict("not_sent", "it is not sent and open at the gallery").beside("state", proposal.told.state));
        };
        let Err(failure) = self.repository.merge(pull).await else {
            self.stands(&proposal, State::Merged, None).await?;
            return self.look(move |stored| stored.one(&id)).await;
        };
        self.kit.log.info("gallery.proposal-not-merged", &[("proposal", &id), ("why", &failure)]);
        let failure = self.failed(failure).await?;
        let kept = failure.clone();
        let now = self.change(move |stored| {
            stored.not_merged(&id, &kept)?;
            stored.one(&id)
        });
        let now = now.await?;
        // It may have been merged or closed there meanwhile.
        self.ask();
        self.changed(proposal.told.of, proposal.account.as_ref());
        Err(not_done("merge_failed", &failure, &now))
    }

    /// Closes a pull request in whose place there is another one. When that fails, it stays open there.
    async fn close(&self, replaced: &Proposal, by: &str) -> Answer<()> {
        let Some(pull) = replaced.pull else { return Ok(()) };
        let why: String = match self.repository.close(pull).await {
            Ok(Pull::Closed) => return self.stands(replaced, State::Closed, Some(by)).await,
            Ok(Pull::Merged) => return self.stands(replaced, State::Merged, None).await,
            Ok(Pull::Open) => "it is still open".into(),
            Err(failure) => failure.to_string(),
        };
        self.kit.log.warn("gallery.proposal-not-closed", &[("proposal", &replaced.told.id), ("why", &why)]);
        Ok(())
    }

    /// Notes how something that was sent stands at the gallery. Once it is merged or replaced, nobody needs its branch.
    pub(super) async fn stands(&self, proposal: &Proposal, state: State, replaced_by: Option<&str>) -> Answer<()> {
        let (id, by) = (proposal.told.id.clone(), replaced_by.map(str::to_owned));
        let has_ended = self.change(move |stored| Ok(stored.stands(&id, state, by.as_deref())?)).await?;
        if has_ended || proposal.check_failed_at.is_some() {
            self.changed(proposal.told.of, proposal.account.as_ref());
        }
        if has_ended {
            self.kit.log.info("gallery.proposal-ended", &[("proposal", &proposal.told.id), ("state", &format_args!("{state:?}"))]);
            if state == State::Merged || replaced_by.is_some() {
                self.remove_branch(proposal).await;
            }
        }
        Ok(())
    }

    /// Removes the branch that the hub made for a proposal, and no other.
    async fn remove_branch(&self, proposal: &Proposal) {
        let (log, id, ours) = (&self.kit.log, &proposal.told.id, branch(proposal));
        if proposal.branch.as_ref() != Some(&ours) {
            return log.warn("gallery.branch-not-removed", &[("proposal", id), ("why", &"it is not the one that was made for it")]);
        }
        match self.repository.remove_branch(&ours).await {
            Ok(true) => log.info("gallery.branch-removed", &[("proposal", id)]),
            Ok(false) => log.info("gallery.branch-gone", &[("proposal", id)]),
            // Without the gallery's own words, as nobody here asked for this.
            Err(failure) => log.warn("gallery.branch-not-removed", &[("proposal", id), ("why", &RepositoryFailure { detail: String::new(), ..failure })]),
        }
    }
}

fn not_done(code: &str, failure: &Failure, proposal: &Proposal) -> Refusal {
    let status = failure.status.map(|status| format!(" {status}")).unwrap_or_default();
    Refusal::conflict(code, format!("the gallery's host did not do it ({}{status})", failure.code)).beside("failure", failure).beside("proposal", proposal)
}
