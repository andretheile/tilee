//! The deletion of an account, for good. It begins with a [`mark`], in the change of whoever has it deleted: from then on
//! the account is for everybody as if it were not there, its place is free, and its handle is nobody's for a year. All the
//! rest is done without a person, one step after the other, and the mark keeps how far it got. So whatever happens
//! meanwhile, it goes on: when a hub starts, and when a hub finds a mark that somebody else made, such as an operator's
//! command.
//!
//! Hubs with the same data share the work. One of them carries out a deletion at a time, for as long as it has the
//! mark's lease, and the others learn from the mark that the account ends, and that it is gone.

mod by_operator;
mod retired;
mod wiping;

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_boards::origins;
use tilee_chat::Chat;
use tilee_kit::live::{Event, Topic};
use tilee_kit::secrets::random_secret;
use tilee_kit::{Answer, Deleted, Deleting, Everyone, Kit, Password, Time};
use tilee_rules::email::EmailAddress;
use tilee_rules::mails::{Mail, Workspace};
use tilee_storage::{Kind, WorkspaceMode};
use tilee_workspaces::Workspaces;
use tokio::task::spawn_blocking;
use tokio::time::{interval, timeout};

use crate::entry::{Entry, handle_in};
use crate::invitations::tell_operators;
use crate::store::Outcome;
use crate::store::deleting::{self, Begun, By, Deletion, With};
pub(crate) use by_operator::{Goes, another_handle, command, unknown};
use retired::Retired;
use wiping::Wiping;

/// The round that looks at the marks.
const ROUND: &str = "deletions";
const LOOKS: Duration = Duration::from_secs(5);
/// A mark belongs to the hub that works on it, which says so again and again. When it stops to, another takes over.
const LEASE: Duration = Duration::from_secs(30);
/// How long the workspace has for signing its agents out.
const SIGN_OUT: Duration = Duration::from_secs(30);
/// How long a mark stays when all is done, so that every hub with the same data has seen it.
const KEEP: Duration = Duration::from_secs(20);
/// What an account has on the disk, each in a folder of its number.
const FOLDERS: [&str; 3] = ["users", "uploads", "publish"];

/// What somebody sends who has an account deleted: that they mean it, and what goes with it.
#[derive(Default, Deserialize, JsonSchema)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
#[schemars(rename = "SureToDelete", !default)]
pub(crate) struct Sure {
    /// The handle, typed again.
    #[schemars(with = "String")]
    handle: Value,
    #[schemars(default)]
    pub password: Password,
    /// The page accounts that nobody else manages.
    #[schemars(default)]
    page_accounts: Option<Vec<String>>,
}

impl Sure {
    /// Whether it is this account that they mean.
    pub(crate) fn is_of(&self, handle: &str) -> bool {
        self.handle.as_str().is_some_and(|typed| handle_in(typed) == handle)
    }

    /// The page accounts, by their handles.
    pub fn with(&self) -> Vec<String> {
        self.page_accounts.iter().flatten().map(|typed| handle_in(typed)).collect()
    }
}

/// What the page is told whose person had an account deleted.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "AccountDeleted")]
pub(crate) struct IsDeleted {
    deleted: bool,
}

impl IsDeleted {
    pub const FROM_NOW_ON: Self = Self { deleted: true };
}

/// Who has an account deleted.
pub(crate) enum Asker<'a> {
    Person,
    /// The administrator with this account, on the page.
    Administrator(&'a str),
    /// Whoever gives the command for it on the server itself. They are told there what is done, and no log is.
    Command,
}

/// What is done of a deletion, in this order.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Done {
    /// The account is for nobody any more, but for its workspace, which may answer for a moment.
    Marked,
    /// The workspace was asked to sign its agents out.
    SignedOut,
    /// The workspace has no way in any more, and one that the server made is to be removed.
    Left,
    /// The account and all that refers to it is gone from what is between the accounts.
    Erased,
    /// So is all that it had for itself, and its name where others have it.
    Forgotten,
    /// It is known when the files of its workspace are gone.
    Settled,
    /// Its person was told.
    Told,
}

impl Done {
    /// As the mark keeps it. It knows some more words from a hub that went in smaller steps.
    fn of(mark: &Deletion) -> Self {
        match &*mark.step {
            "logout" | "tokens" => Self::SignedOut,
            "remove" => Self::Left,
            "database" | "disk" => Self::Erased,
            "memory" => Self::Forgotten,
            "workspace" => Self::Settled,
            "mailed" => Self::Told,
            _ => Self::Marked,
        }
    }

    const fn word(self) -> &'static str {
        match self {
            Self::Marked => "marked",
            Self::SignedOut => "logout",
            Self::Left => "remove",
            Self::Erased => "database",
            Self::Forgotten => "memory",
            Self::Settled => "workspace",
            Self::Told => "mailed",
        }
    }
}

/// Has an account deleted, and with a person the page accounts that nobody else manages: `with` names those. It is a part
/// of the change in which it is decided. What comes back are all accounts that go, first the one that was asked for.
pub(crate) fn mark(kit: &Arc<Kit>, everyone: &Everyone<'_>, account: &str, asker: &Asker<'_>, with: &With) -> Answer<Outcome<Vec<String>>> {
    let by = if matches!(asker, Asker::Person) { By::Person } else { By::Admin };
    let Begun { accounts, taken_off } = match deleting::begin_deletion(everyone, account, by, with, true)? {
        Ok(begun) => begun,
        Err(refused) => return Ok(Err(refused)),
    };
    let by = match asker {
        Asker::Person => Some("person".to_owned()),
        Asker::Administrator(person) => Some(format!("admin @{person}")),
        Asker::Command => None,
    };
    if let Some(by) = by {
        let with: Vec<_> = accounts.iter().skip(1).map(|page| format!("@{page}")).collect();
        kit.log.info("account.deleting", &[("account", &format_args!("@{account}")), ("by", &by), ("with", &with.join(" "))]);
    }
    let kit = Arc::clone(kit);
    everyone.after(move || {
        for page in taken_off.into_iter().filter(|page| !page.sources.is_empty()) {
            kit.live.tell(&Topic::Account(page.account.into()), &Event::changed("sources"));
        }
        kit.work.soon(ROUND);
    });
    Ok(Ok(accounts))
}

/// Has this hub carry out every deletion, those that began before it started too.
pub(crate) fn begin(entry: &Arc<Entry>, workspaces: &Workspaces, chat: &Chat) {
    let kit = &entry.kit;
    let deletions = Arc::new(Deletions {
        entry: Arc::clone(entry),
        workspaces: workspaces.clone(),
        chat: chat.clone(),
        owner: random_secret().into(),
        retired: Retired::beside(&kit.settings.data_dir),
        wiping: Wiping::new(kit, &entry.post),
        known: Mutex::default(),
    });
    // Asked for before anybody is served, so that nobody finds an account that a backup brought back.
    let restored = deletions.retired.deletes_again(kit);
    let round = kit.work.every(ROUND, LOOKS, move || Arc::clone(&deletions).look());
    kit.work.begin(async move {
        restored.await;
        round.soon();
    });
}

struct Deletions {
    entry: Arc<Entry>,
    workspaces: Workspaces,
    chat: Chat,
    /// This hub, as the owner of a lease.
    owner: Arc<str>,
    retired: Retired,
    wiping: Arc<Wiping>,
    /// The accounts whose mark this hub saw, and so ended what it did for them.
    known: Mutex<HashMap<String, Known>>,
}

#[derive(Default)]
struct Known {
    /// This hub works on it now.
    goes_on: bool,
    /// Nothing of it is in this hub's memory any more.
    is_forgotten: bool,
}

impl Deletions {
    fn known(&self) -> MutexGuard<'_, HashMap<String, Known>> {
        self.known.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Looks at every mark, and goes on with those that nobody works on.
    async fn look(self: Arc<Self>) -> Answer<()> {
        let kit = &self.entry.kit;
        let marks = kit.look_at_all(|everyone| Ok(deleting::deletions(everyone)?)).await?;
        let new: Vec<_> = {
            let mut known = self.known();
            known.retain(|account, known| known.goes_on || marks.iter().any(|mark| mark.user == *account));
            marks.iter().filter(|mark| !known.contains_key(&mark.user)).collect()
        };
        if !new.is_empty() {
            self.retired.copies(kit).await;
            tell_operators(&kit.live);
        }
        for mark in new {
            kit.tell(&Deleting { account: mark.user.as_str().into() });
            self.disconnects(&mark.user).await;
            self.known().insert(mark.user.clone(), Known::default());
        }
        for mark in marks {
            if Done::of(&mark) >= Done::Forgotten {
                self.forgets(&mark).await?;
            }
            let is_free = self.known().get_mut(&mark.user).is_some_and(|known| !std::mem::replace(&mut known.goes_on, true));
            if is_free {
                kit.work.begin(Arc::clone(&self).goes_on(mark.user));
            }
        }
        Ok(())
    }

    /// Ends whatever hears of the account here, but for its workspace as long as that may still answer.
    async fn disconnects(&self, account: &str) {
        let (kit, account) = (&self.entry.kit, Arc::from(account));
        kit.live.end(&Topic::Account(Arc::clone(&account)));
        kit.live.end(&Topic::Page(Arc::clone(&account)));
        kit.end_those_who_may_not(Some(&account)).await;
    }

    /// Goes on with one deletion as far as it can be done now, if no other hub does. When something fails, the next round
    /// tries again.
    async fn goes_on(self: Arc<Self>, account: String) {
        let kit = &self.entry.kit;
        let working = Working { all: &self, account: &account, lease: kit.tuning.wait("deletion-lease", LEASE) };
        let done = tokio::select! {
            done = working.steps() => done,
            lost = working.keeps_lease() => lost,
        };
        if let Err(error) = done {
            kit.log.warn("account.delete-failed", &[("account", &format_args!("@{account}")), ("error", &error)]);
        }
    }

    /// Does what comes after what is done. When that has to wait for something, nothing is noted.
    async fn step(self: &Arc<Self>, mark: Arc<Deletion>) -> Answer<()> {
        match Done::of(&mark) {
            Done::Marked => {
                self.signs_agents_out(&mark).await;
                self.notes(&mark, Done::SignedOut, |_, _| Ok(())).await
            }
            Done::SignedOut => self.leaves_workspace(&mark).await,
            Done::Left => self.erases(&mark).await,
            Done::Erased => {
                self.forgets(&mark).await?;
                self.notes(&mark, Done::Forgotten, |_, _| Ok(())).await
            }
            Done::Forgotten => self.settles_workspace(&mark).await,
            Done::Settled => self.tells(&mark).await,
            Done::Told => self.finishes(&mark).await,
        }
    }

    /// Notes that a step is done, with what `work` does in the same change, unless another hub took over.
    async fn notes(self: &Arc<Self>, mark: &Arc<Deletion>, done: Done, work: impl FnOnce(&Self, &Everyone<'_>) -> Answer<()> + Send + 'static) -> Answer<()> {
        let (this, mark) = (Arc::clone(self), Arc::clone(mark));
        let note = self.entry.kit.change_all(move |everyone| {
            everyone.erasing(|| if deleting::step(everyone, &mark.user, &mark.step, done.word(), &this.owner)? { work(&this, everyone) } else { Ok(()) })
        });
        note.await
    }

    /// Has the agents in the workspace signed out, as the person cannot do it any more. Nothing of the server reaches into
    /// a workspace that is the person's own.
    async fn signs_agents_out(&self, mark: &Deletion) {
        if mark.workspace == WorkspaceMode::Provisioned {
            let within = self.entry.kit.tuning.wait("deletion-logout", SIGN_OUT);
            _ = timeout(within, self.chat.signs_out(&mark.user)).await;
        }
    }

    async fn leaves_workspace(self: &Arc<Self>, mark: &Arc<Deletion>) -> Answer<()> {
        let (this, about) = (Arc::clone(self), Arc::clone(mark));
        let leave = self.entry.kit.change_all(move |everyone| {
            let Some(profile) = everyone.account(&about.user)? else { return Ok(()) };
            if let Some(job) = this.workspaces.leave(everyone, &profile)? {
                deleting::keep_job(everyone, &about.user, &job)?;
                deleting::step(everyone, &about.user, &about.step, Done::Left.word(), &this.owner)?;
            }
            Ok(())
        });
        leave.await?;
        // Its line was that of a token that may not even answer now.
        self.entry.kit.end_those_who_may_not(Some(&mark.user)).await;
        Ok(())
    }

    /// Takes the account out of what is between the accounts, with all that refers to it.
    async fn erases(self: &Arc<Self>, mark: &Arc<Deletion>) -> Answer<()> {
        let about = Arc::clone(mark);
        let erase = self.notes(mark, Done::Erased, move |this, everyone| {
            origins::forget(everyone, &about.user, &this.entry.kit.settings.name)?;
            tilee_gallery::forget(everyone, &about.user)?;
            if let Some(address) = about.mail_to.as_deref().and_then(EmailAddress::read) {
                this.entry.post.forget(everyone, &address)?;
            }
            Ok(deleting::erase(everyone, &about)?)
        });
        erase.await
    }

    /// Forgets the account here, once: what it had for itself, its name in what others have, and what is in memory.
    async fn forgets(&self, mark: &Deletion) -> Answer<()> {
        if self.known().get(&mark.user).is_some_and(|known| known.is_forgotten) {
            return Ok(());
        }
        let kit = &self.entry.kit;
        self.wiping.files(kit.forget(&mark.user, &mark.handle).await?);
        kit.tell(&Deleted { account: mark.user.as_str().into() });
        self.disconnects(&mark.user).await;
        self.removes_folders(&mark.user).await;
        self.known().entry(mark.user.clone()).or_default().is_forgotten = true;
        Ok(())
    }

    async fn removes_folders(&self, account: &str) {
        let data = &self.entry.kit.settings.data_dir;
        for folder in FOLDERS.iter().filter_map(|of| tilee_disk::below(&data.join(of), account)) {
            let removed = spawn_blocking(move || tilee_disk::remove(&folder)).await;
            if let Ok(Err(error)) = removed {
                self.entry.kit.log.warn("account.folder-left", &[("account", &format_args!("@{account}")), ("error", &error)]);
            }
        }
    }

    /// Waits until it is known when the files of a workspace that the server made are gone, as the person is told that.
    async fn settles_workspace(self: &Arc<Self>, mark: &Arc<Deletion>) -> Answer<()> {
        let (this, mark) = (Arc::clone(self), Arc::clone(mark));
        let settle = self.entry.kit.change_all(move |everyone| {
            let days = match &mark.job {
                Some(job) if mark.workspace == WorkspaceMode::Provisioned => {
                    let Some(days) = this.workspaces.left(everyone, &mark.handle, job, mark.started_at)? else { return Ok(()) };
                    days
                }
                _ => 0,
            };
            if deleting::step(everyone, &mark.user, &mark.step, Done::Settled.word(), &this.owner)? && days > 0 {
                deleting::keep_days(everyone, &mark.user, days)?;
                // Its place on the server is free now.
                deleting::keep_job(everyone, &mark.user, "removed")?;
            }
            Ok(())
        });
        settle.await
    }

    /// Tells the person by mail, in the very change that notes it, and so once.
    async fn tells(self: &Arc<Self>, mark: &Arc<Deletion>) -> Answer<()> {
        let about = Arc::clone(mark);
        let tell = self.notes(mark, Done::Told, move |this, everyone| {
            let Deletion { handle, kind, by, workspace, days, .. } = &*about;
            let Some(address) = about.mail_to.as_deref().filter(|_| *kind == Kind::Person).and_then(EmailAddress::read) else { return Ok(()) };
            let workspace = match (workspace, days.and_then(|days| u32::try_from(days).ok())) {
                (WorkspaceMode::Byo, _) => Workspace::Theirs,
                (WorkspaceMode::Provisioned, Some(days)) => Workspace::Ours { days },
                _ => Workspace::None,
            };
            let language = about.language.as_deref().and_then(|language| language.parse().ok()).unwrap_or_default();
            this.entry.post.send(everyone, &address, language, &Mail::AccountDeleted { handle, by_admin: *by == By::Admin, workspace })?;
            Ok(())
        });
        tell.await
    }

    /// Takes the mark away once every hub had the time to see it.
    async fn finishes(self: &Arc<Self>, mark: &Arc<Deletion>) -> Answer<()> {
        let kit = &self.entry.kit;
        let keep = kit.tuning.wait("deletion-keep", KEEP);
        let (this, about) = (Arc::clone(self), Arc::clone(mark));
        let finish = kit.change_all(move |everyone| Ok(everyone.now() >= about.step_at + keep && deleting::end_deletion(everyone, &about.user, &this.owner)?));
        if !finish.await? {
            return Ok(());
        }
        // Something that was still on its way may have brought a folder back.
        self.removes_folders(&mark.user).await;
        // Before it is said that the account is deleted: a log that is said to be empty after that has nothing of it.
        self.wiping.log(mark.mail_to.as_deref().and_then(EmailAddress::read));
        // Nobody knows the number any more.
        kit.log.info("account.deleted", &[("account", &format_args!("@{}", mark.handle))]);
        kit.happened("account.deleted", [("account", mark.user.as_str().into())]);
        Ok(())
    }
}

/// This hub works on a deletion until this is dropped, which it is as well when the hub ends.
struct Working<'a> {
    all: &'a Arc<Deletions>,
    account: &'a str,
    lease: Duration,
}

impl Working<'_> {
    /// One step after the other, until one has to wait.
    async fn steps(&self) -> Answer<()> {
        let mut last = None;
        while let Some(mark) = self.take().await? {
            let done = Done::of(&mark);
            if last == Some(done) {
                break;
            }
            last = Some(done);
            self.all.step(Arc::new(mark)).await?;
        }
        Ok(())
    }

    /// The mark, whose lease is this hub's from now on; `None` when it is another's, or all is done.
    async fn take(&self) -> Answer<Option<Deletion>> {
        let (owner, account, lease) = (Arc::clone(&self.all.owner), self.account.to_owned(), self.lease);
        let take = self.all.entry.kit.change_all(move |everyone| {
            let until: Time = everyone.now() + lease;
            Ok(if deleting::lease(everyone, &account, &owner, until)? { deleting::deletion(everyone, &account)? } else { None })
        });
        take.await
    }

    /// Goes on for as long as the lease is this hub's.
    async fn keeps_lease(&self) -> Answer<()> {
        let mut times = interval((self.lease / 3).max(Duration::from_millis(10)));
        times.tick().await;
        loop {
            times.tick().await;
            if self.take().await?.is_none() {
                return Ok(());
            }
        }
    }
}

impl Drop for Working<'_> {
    fn drop(&mut self) {
        let (owner, account) = (Arc::clone(&self.all.owner), self.account.to_owned());
        drop(self.all.entry.kit.change_all(move |everyone| Ok(deleting::release(everyone, &account, &owner)?)));
        if let Some(known) = self.all.known().get_mut(self.account) {
            known.goes_on = false;
        }
    }
}
