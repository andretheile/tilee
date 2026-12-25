//! Single notes that people show each other.
//!
//! What an assistant noted is in files of its person's workspace, which only that person looks into. They may show somebody
//! single facts of a page, and with them the page's title, kind and first words. Whoever is shown something is asked once
//! whether they want to look, and sees nothing before; they can end it at any time, and refuse to be asked again. Notes are
//! shown to single people, and only to look at.
//!
//! Nothing in a file says who sees it, and no assistant can show anything. What others see are copies, made when the person
//! said yes to exactly these words ([`entry`]), so that they are there while the workspace sleeps, and stay as they are until
//! the person changes the note, or says yes to other words ([`sight`]). A right ends before its copy goes, and is there
//! before its copy comes: a hub that stops in between shows less, and never more.

mod entry;
mod kept;
mod own;
mod shown;
mod sight;

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use tilee_chat::Ended;
use tilee_kit::limits::Rate;
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Answer, Deleting, Everyone, Kit, Refusal, Routes, Turns};
use tilee_rules::notes::{EntryId, PageEntries};
use tilee_storage::tiles::NoteCopy;
use tilee_storage::{Pending, State};
use tilee_workspaces::Arrived;
use tokio::sync::oneshot;

use crate::{Actor, Sharing};
use entry::{Entry, Set};
use kept::{Copies, Reader, Reply};
use sight::{Edit, Sight};

/// How often a person's page asks about their notes within a minute. Somebody who goes through what is to be checked asks up
/// to four times for each answer: the page as it was, the change, and what is shown of it again.
const ASKED: usize = 240;
/// How often the files of all accounts are gone through.
const SWEPT: Duration = Duration::from_secs(6 * 60 * 60);

pub(crate) struct Notes {
    /// The changes of what one account shows go one after the other: each begins with the copies that the last one left.
    turns: Turns,
    asked: Rate<Arc<str>>,
}

impl Default for Notes {
    fn default() -> Self {
        Self { turns: Turns::default(), asked: Rate::new(ASKED, Duration::from_secs(60)).forgetting() }
    }
}

pub(crate) fn routes(sharing: &Arc<Sharing>) -> Routes {
    own::routes(sharing).and(shown::routes(sharing))
}

pub(crate) fn begin(sharing: &Arc<Sharing>) {
    let kit = &sharing.kit;
    let weak = Arc::downgrade(sharing);
    kit.on(move |Arrived { account, .. }: &Arrived| {
        if let Some(this) = weak.upgrade() {
            this.look_after_notes(account);
        }
    });
    let weak = Arc::downgrade(sharing);
    kit.on(move |Ended { account, .. }: &Ended| {
        if let Some(this) = weak.upgrade() {
            this.look_after_notes(account);
        }
    });
    let weak = Arc::downgrade(sharing);
    kit.on(move |Deleting { account }: &Deleting| {
        if let Some(this) = weak.upgrade() {
            let account = Arc::clone(account);
            this.clone().aside("notes.not-ended", async move { this.leaves_notes(&account).await });
        }
    });
    let weak = Arc::downgrade(sharing);
    let round = kit.work.every("files", SWEPT, move || {
        let this = weak.upgrade();
        async move {
            match this {
                Some(this) => this.sweep_notes().await,
                None => Ok(()),
            }
        }
    });
    kit.work.begin(async move { round.now().await });
}

/// Entries of one set that a workspace was asked about. What it says or leaves out is about these and no others.
struct Asked {
    set: Set,
    entries: HashSet<EntryId>,
}

impl Asked {
    fn has(&self, entry: &Entry) -> bool {
        entry.set == self.set && self.entries.contains(&entry.id)
    }
}

/// The copies are on their way to where the rights are.
#[must_use]
struct Tidied(oneshot::Receiver<Pending<(), Refusal>>);

impl Tidied {
    async fn done(self) -> Answer<()> {
        self.0.await.map_err(Refusal::broken)?.await
    }
}

impl Sharing {
    async fn copies(&self, owner: &str) -> Answer<Copies> {
        self.kit.look(owner, Copies::of).await
    }

    /// What `reader` is shown of an owner's notes now, and what they answered to it; `None` when it is nothing to them: they
    /// were never asked, want nothing from this owner, or one of the two is no person who is served.
    async fn shown_by(&self, owner: &str, reader: &str) -> Answer<Option<(Reply, Sight)>> {
        let copies = self.copies(owner).await?;
        let (owner, reader) = (owner.to_owned(), reader.to_owned());
        let shown = self.kit.look_at_all(move |everyone| {
            let reply = kept::reply(everyone, &owner, &reader)?.filter(|reply| *reply != Reply::Never);
            match reply {
                Some(reply) if kept::are_people(everyone, [&owner, &reader])? => Ok(Some((reply, kept::sight(everyone, &owner, &reader, &copies)?))),
                _ => Ok(None),
            }
        });
        shown.await
    }

    /// Everybody whom the owner shows anything.
    async fn readers(&self, owner: &str) -> Answer<Vec<Reader>> {
        let copies = self.copies(owner).await?;
        let owner = owner.to_owned();
        self.kit.look_at_all(move |everyone| kept::readers(everyone, &owner, &copies)).await
    }

    /// The entries of one set that somebody is shown.
    async fn shown_of(&self, owner: &str, set: &Set) -> Answer<Asked> {
        let copies = self.copies(owner).await?;
        Ok(Asked { set: set.clone(), entries: copies.entries().filter(|entry| entry.set == *set).map(|entry| entry.id.clone()).collect() })
    }

    /// Has `work` change what the owner shows to whom: all of it, or nothing when it refuses. Everybody who sees something
    /// else then is told, once it is there.
    async fn change_notes<T: Send + 'static>(
        self: &Arc<Self>,
        by: impl Into<Actor>,
        owner: &Arc<str>,
        work: impl FnOnce(&Everyone<'_>, &mut Vec<Reader>) -> Answer<T> + Send + 'static,
    ) -> Answer<T> {
        let _turn = self.notes.turns.at(owner).await;
        let copies = self.copies(owner).await?;
        let (this, by, account) = (Arc::clone(self), by.into(), Arc::clone(owner));
        let change = self.kit.change_all(move |everyone| {
            by.still(everyone)?;
            let mut readers = kept::readers(everyone, &account, &copies)?;
            let mut before: HashMap<_, _> = readers.iter().map(|reader| (reader.known.id.clone(), reader.sight.clone())).collect();
            let done = work(everyone, &mut readers)?;
            let (mut people, mut new) = (BTreeSet::new(), Vec::new());
            for Reader { known, sight } in readers {
                let was = before.remove(&known.id).unwrap_or_default();
                if sight != was {
                    kept::keep(everyone, &account, &known.id, &sight)?;
                    new.extend(sight.entries().iter().filter(|entry| !was.entries().contains(entry)).map(Entry::copy));
                    people.insert(known.id);
                }
            }
            kept::unask(everyone, &account)?;
            if people.is_empty() {
                return Ok((done, None));
            }
            let (kit, owner) = (Arc::clone(&this.kit), Arc::clone(&account));
            Ok((done, Some(this.tidy_notes(everyone, &account, new, move || tell(&kit, Some(&owner), &people))?)))
        });
        let (done, tidied) = change.await?;
        if let Some(tidied) = tidied {
            tidied.done().await?;
        }
        Ok(done)
    }

    /// Once the rights are changed, writes these copies, deletes every copy that nobody has a right to, and then `tells`. That
    /// goes in the order in which rights are changed, and also when nobody waits for it any more.
    fn tidy_notes(&self, everyone: &Everyone<'_>, owner: &Arc<str>, copies: Vec<NoteCopy>, tells: impl FnOnce() + Send + 'static) -> Answer<Tidied> {
        let wanted = kept::wanted(everyone, owner)?;
        let (kit, owner) = (Arc::clone(&self.kit), Arc::clone(owner));
        let (done, kept) = oneshot::channel();
        everyone.after(move || {
            let tidied = kit.change(&owner, move |own| {
                own.set_shown(&copies, &wanted)?;
                own.after(tells);
                Ok(())
            });
            let _ = done.send(tidied);
        });
        Ok(Tidied(kept))
    }

    /// Takes away what is no longer in the owner's notes: of what the workspace was asked about, all that is on none of the
    /// pages that it has `now`, or on another page than the one that it was shown on.
    ///
    /// `was` is how they were right before the owner changed something themself. What they changed is passed on to whoever
    /// sees it, and nothing is shown that was not there before.
    async fn follow_notes(self: &Arc<Self>, owner: &Arc<str>, asked: Asked, was: Option<&[PageEntries]>, now: &[PageEntries]) -> Answer<()> {
        let edit = was.map(|was| Edit::new(&asked.set, was, now));
        let mut there = HashSet::new();
        for page in now {
            there.insert((EntryId::from(page.id.clone()), page.id.clone()));
            for fact in &page.facts {
                let fact = fact.id.clone().into();
                if edit.as_ref().is_none_or(|edit| edit.had(&fact)) {
                    there.insert((fact, page.id.clone()));
                }
            }
        }
        let followed = self.change_notes(Actor::Hub, owner, move |_, readers| {
            for Reader { sight, .. } in readers {
                if let Some(edit) = &edit {
                    sight.follow(edit, |entry| asked.has(entry));
                }
                sight.end(|entry| asked.has(entry) && !there.contains(&(entry.id.clone(), entry.page.clone())));
            }
            Ok(())
        });
        followed.await
    }

    /// Looks whether what the account shows is still in its notes: when its workspace is back, and when a run of its agents is
    /// over. It wakes no workspace, and without an answer all of it stays.
    pub(crate) fn look_after_notes(self: &Arc<Self>, account: &Arc<str>) {
        let (this, owner) = (Arc::clone(self), Arc::clone(account));
        self.aside("notes.not-checked", async move {
            let of = Arc::clone(&owner);
            if !this.kit.look_at_all(move |everyone| kept::shows_any(everyone, &of)).await? {
                return Ok(());
            }
            let sets: HashSet<Set> = this.copies(&owner).await?.entries().map(|entry| entry.set.clone()).collect();
            for set in sets {
                let asked = this.shown_of(&owner, &set).await?;
                if let Some(pages) = this.entries_now(&owner, &asked).await {
                    this.follow_notes(&owner, asked, None, &pages).await?;
                }
            }
            Ok(())
        });
    }

    /// An account is being deleted: the copies that only it was shown go, and nobody has anything of it on their page.
    async fn leaves_notes(self: &Arc<Self>, account: &Arc<str>) -> Answer<()> {
        let (this, account) = (Arc::clone(self), Arc::clone(account));
        let change = self.kit.change_all(move |everyone| {
            let mut tidied = Vec::new();
            for owner in kept::end_all_for(everyone, &account)? {
                kept::unask(everyone, &owner)?;
                if is_there(everyone, &owner)? {
                    let (kit, owner): (_, Arc<str>) = (Arc::clone(&this.kit), owner.into());
                    let of = Arc::clone(&owner);
                    tidied.push(this.tidy_notes(everyone, &owner, Vec::new(), move || tell(&kit, Some(&of), &BTreeSet::new()))?);
                }
            }
            let (kit, readers) = (Arc::clone(&this.kit), kept::people(everyone, &account)?.into_iter().map(|reader| reader.id).collect());
            everyone.after(move || tell(&kit, None, &readers));
            Ok(tidied)
        });
        for tidied in change.await? {
            tidied.done().await?;
        }
        Ok(())
    }

    /// Goes through the files of all accounts, and deletes what was kept there for long enough: earlier and proposed
    /// contents of tiles, and copies of notes that nobody sees, which a hub that stopped in between left behind. They are gone
    /// when this returns. A file in which that fails does not keep the others waiting.
    async fn sweep_notes(self: &Arc<Self>) -> Answer<()> {
        let mut swept = Ok(());
        for owner in self.kit.sweep_files().await? {
            swept = self.sweep_notes_of(owner.into()).await.and(swept);
        }
        swept
    }

    async fn sweep_notes_of(self: &Arc<Self>, owner: Arc<str>) -> Answer<()> {
        let this = Arc::clone(self);
        let change = self.kit.change_all(move |everyone| match is_there(everyone, &owner)? {
            true => this.tidy_notes(everyone, &owner, Vec::new(), || ()).map(Some),
            false => Ok(None),
        });
        match change.await? {
            Some(tidied) => tidied.done().await,
            None => Ok(()),
        }
    }
}

/// Whether something can still be written into the account's file.
fn is_there(everyone: &Everyone<'_>, account: &str) -> Answer<bool> {
    Ok(matches!(everyone.state(account)?, State::Served | State::Suspended))
}

/// Has the pages of the owner and of these readers ask again. A reader's page asks for its notices too: being shown
/// something is one, until there is an answer.
fn tell(kit: &Kit, owner: Option<&str>, readers: &BTreeSet<String>) {
    let tell = |account: &str, what: &'static str| kit.live.tell(&Topic::Account(account.into()), &Event::changed(what));
    if let Some(owner) = owner {
        tell(owner, "shown-notes");
    }
    for reader in readers {
        tell(reader, "shown-notes");
        tell(reader, "notices");
    }
}
