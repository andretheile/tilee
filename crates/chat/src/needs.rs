//! What the chat needs workspaces for: runs, sign-ins, and checks of agents.

use std::sync::Arc;

use tilee_kit::{Answer, Time, moment};
use tilee_workspaces::{Need, When, Why};

use crate::run::{Kept, Origin, Status, Underway};
use crate::{Chat, Conversation};

impl Chat {
    /// All that goes there or waits to, of every account or of one.
    pub(crate) async fn needs(&self, only: Option<Arc<str>>) -> Answer<Vec<Need>> {
        let of = |account: &Arc<str>, kept: Vec<Kept>| kept.iter().map(|kept| of_run(account, kept)).collect::<Vec<_>>();
        let mut needs = if let Some(account) = &only {
            of(account, self.kit.look(account, |own| Ok(Underway::of(own)?.all().collect())).await?)
        } else {
            let mut needs = Vec::new();
            for found in self.kit.runs_underway().await? {
                let runs = found.runs.into_iter().map(|one| Ok(one.run.read()?)).collect::<Answer<_>>()?;
                needs.extend(of(&found.account.into(), runs));
            }
            needs
        };
        for (what, going) in [("a sign-in is in progress", self.signing.all_going()), ("a check of an agent is going", self.checks.all_going())] {
            let going = going.into_iter().filter(|(account, ..)| only.as_ref().is_none_or(|only| only == account));
            needs.extend(going.map(|(account, agent, since)| Need { account, when: When::Now, what: format!("{what} ({agent}, since {})", moment(Some(&since.to_string()))) }));
        }
        Ok(needs)
    }
}

impl Kept {
    /// What a workspace that sleeps is woken for when this run waits for it.
    pub fn wakes_for(&self) -> Why {
        if self.run.origin == Origin::Routine { Why::Routine } else { Why::Chat }
    }
}

fn of_run(account: &Arc<str>, kept: &Kept) -> Need {
    let (when, does, since): (_, _, Time) = match kept.run.status {
        Status::Queued => (When::Waits(kept.wakes_for()), "waits", kept.taken_at),
        _ => (When::Now, "runs", kept.run.started_at.unwrap_or(kept.taken_at)),
    };
    let whose = match &kept.run.conversation {
        _ if kept.run.origin == Origin::Routine => "a routine's run".to_owned(),
        Conversation::Tile(tile) => format!("a tile chat's run, of {tile}"),
        Conversation::Assistant => "the assistant's run".to_owned(),
        Conversation::Builder => "the builder's run".to_owned(),
    };
    Need { account: Arc::clone(account), when, what: format!("an agent run {does} ({}, {whose}, since {})", kept.run.id, moment(Some(&since.to_string()))) }
}
