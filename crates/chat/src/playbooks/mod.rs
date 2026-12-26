//! Playbooks: what the builder wrote for the assistant about how to work with a tile (`playbooks/<tile>.md` in the
//! workspace). Their person reads them on the page, and nobody else does, and switches off those that the assistant shall
//! not follow.
//!
//! One that is on is in the workspace and nowhere else. One that is switched off is kept here as its person read it, and
//! the workspace deletes it; until it did, the assistant begins nothing, so that it never follows what is off. Only this
//! very text can be switched on again. What the builder writes for the tile meanwhile stays off, too: it is what its
//! person reads from then on.
//!
//! Some come with a tile from the gallery, if their person says yes to them. The hub switches these off by itself when
//! the gallery has their idea no more, or an administrator hid it.

mod kept;
mod routes;

use std::collections::{BTreeSet, HashMap};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use futures_util::future::BoxFuture;
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::json;
use tilee_boards::{Board, Part, Shown, Stored, Types, View};
use tilee_channels::{Asker, Notice, NoticeTile};
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Answer, Caller, Everyone, Refusal, Time};
use tilee_rules::Language;
use tilee_rules::hash::Sha256;
use tilee_rules::playbook::problems;
use tilee_rules::triggers::PlaybookSet;
use tilee_workspaces::{Trigger, Why};

use crate::Chat;
use crate::notices::{Entry, Facts};

use kept::{Off, Taken};

pub(crate) use kept::Stopped;
pub(crate) use routes::of as routes;

/// How often is looked whether the gallery still has what came with a tile.
pub(crate) const LOOKS: Duration = Duration::from_secs(30);
/// How long after a tile came from the gallery a board without it may be one that was sent before.
const ON_ITS_WAY: Duration = Duration::from_secs(2 * 60);

/// How an idea of the gallery stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Idea {
    Listed,
    /// By an administrator: itself, its project or its gallery.
    Hidden,
    Gone,
}

/// What came of the playbook of a tile when it was taken from the gallery, or got a newer version from there.
#[derive(Clone, Copy, Debug)]
pub enum Came<'a> {
    /// The person was shown this one, and said yes or no to it. After a no the workspace does not have it.
    Shown { idea: &'a str, version: i64, text: &'a str, sha256: &'a str, is_agreed: bool },
    /// The newer version has the same.
    Same { version: i64 },
    /// The newer version has none. The person's own stays, if the builder made it that.
    Without { is_own: bool },
}

/// What is known between the accounts of the playbook of a tile. One that is on and not from the gallery is only in the
/// workspace.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Playbook {
    pub from: Option<FromIdea>,
    /// The text that is switched off, and its hash.
    pub off: Option<(String, String)>,
    /// It is being switched on or off right now.
    pub is_switching: bool,
}

/// The idea that a playbook came with, and what it was then.
#[derive(Clone, Debug, PartialEq)]
pub struct FromIdea {
    pub idea: String,
    pub version: i64,
    pub text: String,
    pub sha256: String,
}

/// What is known for only as long as it goes on.
#[derive(Default)]
pub(crate) struct Switches(Mutex<Table>);

type Table = HashMap<(Arc<str>, String), Switch>;

#[derive(Default)]
struct Switch {
    /// The workspace is asked to switch it on or off.
    asked: Option<bool>,
    /// The tile just came from the gallery, and is taken for there until then.
    came: Option<Time>,
}

/// A playbook as its person sees it.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "PlaybookInfo")]
struct Seen {
    widget: String,
    /// The tile's, or its name.
    title: String,
    state: OnOff,
    /// It is not so yet: the workspace was asked, or is not there.
    pending: bool,
    /// Null when it has not the form of one, so that something could be hidden in it.
    text: Option<String>,
    /// Of the text. To switch it on takes this, so that nothing else is switched on than what was read.
    sha256: String,
    off_since: Option<Time>,
    /// It is off, and the builder wrote it again since: this is the new text.
    rewritten: bool,
    /// Null for one that the builder wrote.
    taken: Option<SeenTaken>,
}

#[derive(Clone, Copy, PartialEq, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
enum OnOff {
    On,
    Off,
}

/// The idea of the gallery that a playbook came with, and its person's word on it.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "TakenPlaybook")]
struct SeenTaken {
    entry: String,
    version: i64,
    /// When the person said yes to it; null after a no.
    agreed_at: Option<Time>,
    /// It is another one now, and so the person's own.
    edited: bool,
    /// The hub switched it off by itself.
    stopped: Option<Stopped>,
    /// It cannot be switched on.
    hidden: bool,
}

impl Switches {
    fn asked(&self, account: &str, tile: &str) -> Option<bool> {
        self.table().get(&(account.into(), tile.to_owned())).and_then(|switch| switch.asked)
    }

    /// The workspace is asked from now on; `false` when it is already.
    fn asks(&self, account: &str, tile: &str, on: bool) -> bool {
        let mut table = self.table();
        let switch = table.entry((account.into(), tile.to_owned())).or_default();
        let is_first = switch.asked.is_none();
        switch.asked.get_or_insert(on);
        is_first
    }

    fn answered(&self, account: &str, tile: &str) {
        if let Some(switch) = self.table().get_mut(&(account.into(), tile.to_owned())) {
            switch.asked = None;
        }
    }

    fn comes(&self, account: &str, tile: &str, now: Time) {
        self.table().entry((account.into(), tile.to_owned())).or_default().came = Some(now + ON_ITS_WAY);
    }

    fn just_came(&self, account: &str, tile: &str, now: Time) -> bool {
        self.table().get(&(account.into(), tile.to_owned())).and_then(|switch| switch.came).is_some_and(|until| until > now)
    }

    /// Forgets what is over.
    fn tidy(&self, now: Time) {
        self.table().retain(|_, switch| switch.asked.is_some() || switch.came.is_some_and(|until| until > now));
    }

    pub fn forget(&self, account: &str) {
        self.table().retain(|(whose, _), _| **whose != *account);
    }

    fn table(&self) -> MutexGuard<'_, Table> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Chat {
    /// Says once how an idea of the gallery stands.
    pub fn asks_ideas(&self, how: impl Fn(&Everyone<'_>, &str) -> Answer<Idea> + Send + Sync + 'static) {
        _ = self.asks.ideas.set(Box::new(how));
        self.ideas_changed();
    }

    /// Ideas of the gallery stand otherwise than before. That is found anyway, but not at once.
    pub fn ideas_changed(&self) {
        self.kit.work.soon("playbooks");
    }

    /// A tile of the account came from the gallery or got a newer version from there, and this came of its playbook. To be
    /// said in the step that keeps the rest of it.
    pub fn playbook_came(&self, everyone: &Everyone<'_>, account: &str, tile: &str, came: Came<'_>) -> Answer<()> {
        let now = everyone.now();
        match came {
            Came::Shown { idea, version, text, sha256, is_agreed } => {
                let (text, sha256) = (text.to_owned(), sha256.to_owned());
                Taken { idea: idea.to_owned(), version, text: text.clone(), sha256: sha256.clone(), agreed_at: is_agreed.then_some(now), stopped: None }
                    .keep(everyone, account, tile)?;
                if is_agreed {
                    Off::forget(everyone, account, tile)?;
                } else {
                    Off { text, sha256, since: now, is_there: false, is_rewritten: false }.keep(everyone, account, tile)?;
                }
            }
            Came::Same { version } => {
                if let Some(taken) = Taken::of(everyone, account, tile)? {
                    Taken { version, ..taken }.keep(everyone, account, tile)?;
                }
            }
            Came::Without { is_own } => {
                Taken::forget(everyone, account, tile)?;
                if !is_own {
                    Off::forget(everyone, account, tile)?;
                }
            }
        }
        if !matches!(came, Came::Without { .. }) {
            let (switches, account, tile) = (Arc::clone(&self.switches), account.to_owned(), tile.to_owned());
            everyone.after(move || switches.comes(&account, &tile, now));
        }
        self.has_other_playbooks(everyone, account);
        Ok(())
    }

    pub fn playbook_of(&self, everyone: &Everyone<'_>, account: &str, tile: &str) -> Answer<Playbook> {
        let from = Taken::of(everyone, account, tile)?.map(|Taken { idea, version, text, sha256, .. }| FromIdea { idea, version, text, sha256 });
        let (off, asked) = (Off::of(everyone, account, tile)?, self.switches.asked(account, tile));
        Ok(Playbook {
            from,
            is_switching: asked.is_some() || off.as_ref().is_some_and(|off| off.is_there),
            off: off.filter(|_| asked != Some(true)).map(|off| (off.text, off.sha256)),
        })
    }

    /// Whether the assistant may begin something for the account now: not while its workspace has a playbook that is off.
    pub(crate) fn follows_what_it_may(&self, everyone: &Everyone<'_>, account: &str) -> Answer<bool> {
        Ok(!Off::is_any_there(everyone, account)?)
    }

    /// The playbooks of an account's tiles, by the titles of these.
    fn playbooks(&self, everyone: &Everyone<'_>, account: &str, draft: &Board) -> Answer<Vec<Seen>> {
        let language = everyone.choices(account)?.and_then(|choices| choices.language?.parse().ok()).unwrap_or(Language::En);
        let (off, mut taken) = (Off::all(everyone, account)?, Taken::all(everyone, account)?);
        let mut seen = Vec::new();
        let tiles: BTreeSet<&str> = off.keys().map(String::as_str).chain(draft.playbooks().map(|(tile, _)| &**tile)).filter(|tile| draft.has(tile)).collect();
        for tile in tiles {
            let (off, asked) = (off.get(tile), self.switches.asked(account, tile));
            let (text, sha256) = match (off, draft.playbook(tile)) {
                (Some(off), _) => (&*off.text, &*off.sha256),
                (None, Some(there)) => (there.text, there.sha256),
                (None, None) => continue,
            };
            let state = if off.is_some() && asked != Some(true) { OnOff::Off } else { OnOff::On };
            let taken = taken.remove(tile).map(|taken| {
                Ok::<_, Refusal>(SeenTaken {
                    hidden: self.idea(everyone, &taken.idea)? == Idea::Hidden,
                    edited: taken.sha256 != sha256,
                    entry: taken.idea,
                    version: taken.version,
                    agreed_at: taken.agreed_at,
                    stopped: taken.stopped.map(|(why, _)| why),
                })
            });
            seen.push(Seen {
                widget: tile.to_owned(),
                title: draft.tiles.get(tile).map_or(tile, |there| there.manifest.title_in(language)).to_owned(),
                state,
                pending: off.is_some_and(|off| off.is_there || asked.is_some()),
                text: problems(text).is_empty().then(|| text.to_owned()),
                sha256: sha256.to_owned(),
                off_since: off.filter(|_| state == OnOff::Off).map(|off| off.since),
                rewritten: off.is_some_and(|off| off.is_rewritten),
                taken: taken.transpose()?,
            });
        }
        seen.sort_by_cached_key(|playbook| playbook.title.to_lowercase());
        Ok(seen)
    }

    fn playbook(&self, everyone: &Everyone<'_>, account: &str, draft: &Board, tile: &str) -> Answer<Seen> {
        self.playbooks(everyone, account, draft)?.into_iter().find(|playbook| playbook.widget == tile).ok_or_else(|| none(tile))
    }

    /// An idea of a hub without a gallery is as good as listed: nobody took it back.
    fn idea(&self, everyone: &Everyone<'_>, idea: &str) -> Answer<Idea> {
        self.asks.ideas.get().map_or(Ok(Idea::Listed), |how| how(everyone, idea))
    }

    /// Switches one off, at once as far as the assistant is concerned. The answer has the id of what the workspace is asked,
    /// if it is there.
    async fn switches_off(&self, account: &Arc<str>, tile: &str, why: Option<Stopped>) -> Answer<(Seen, Option<String>)> {
        let draft = self.boards.current(account, View::Draft).await?;
        let (chat, of, name) = (self.clone(), Arc::clone(account), tile.to_owned());
        let set = self.kit.change_all(move |everyone| {
            let draft = draft.now();
            match (Off::of(everyone, &of, &name)?, draft.playbook(&name).filter(|_| draft.has(&name))) {
                (Some(_), _) if !draft.has(&name) => return Err(none(&name)),
                (Some(_), _) if chat.switches.asked(&of, &name) == Some(true) => return Err(busy()),
                (Some(_), _) => {}
                (None, None) => return Err(none(&name)),
                (None, Some(there)) => {
                    Off { text: there.text.to_owned(), sha256: there.sha256.to_owned(), since: everyone.now(), is_there: true, is_rewritten: false }.keep(everyone, &of, &name)?;
                    if let (Some(why), Some(taken)) = (why, Taken::of(everyone, &of, &name)?) {
                        Taken { stopped: Some((why, everyone.now())), ..taken }.keep(everyone, &of, &name)?;
                    }
                    chat.has_other_playbooks(everyone, &of);
                }
            }
            Ok((Off::of(everyone, &of, &name)?.is_some_and(|off| off.is_there), draft))
        });
        let (is_there, draft) = set.await?;
        let asked = if is_there { self.deletes(account, tile).await } else { None };
        let (chat, of, name) = (self.clone(), Arc::clone(account), tile.to_owned());
        let seen = self.kit.look_at_all(move |everyone| chat.playbook(everyone, &of, &draft, &name)).await?;
        if seen.pending && asked.is_none() {
            // It is asked as soon as it is there.
            let (chat, of) = (self.clone(), Arc::clone(account));
            self.kit.work.begin(async move { _ = chat.workspaces.wake(&of, Why::Setting).await });
        }
        Ok((seen, asked))
    }

    /// Switches one on that is off: this very text, which is what its person read.
    async fn switches_on(&self, caller: &Caller, tile: &str, sha256: String) -> Answer<(Seen, Option<String>)> {
        let account = &caller.account;
        self.workspaces.wake(account, Why::Setting).await;
        let draft = self.boards.current(account, View::Draft).await?;
        let (chat, of, name, still) = (self.clone(), Arc::clone(account), tile.to_owned(), caller.clone());
        let set = self.kit.change_all(move |everyone| {
            still.still(everyone)?;
            let draft = draft.now();
            let off = Off::of(everyone, &of, &name)?.filter(|_| draft.has(&name)).ok_or_else(|| none(&name))?;
            if off.sha256 != sha256 {
                return Err(Refusal::conflict("changed", "the instructions are not the ones shown any more: read them again before you switch them on"));
            }
            if let Some(taken) = Taken::of(everyone, &of, &name)?
                && chat.idea(everyone, &taken.idea)? == Idea::Hidden
            {
                let why = "an administrator hid the gallery idea these instructions came with, so they stay off while it is hidden";
                return Err(Refusal::conflict("playbook_hidden", why));
            }
            if !problems(&off.text).is_empty() {
                let why = "these instructions break the form a playbook must have, so they cannot be switched on; ask your builder to write them again";
                return Err(Refusal::conflict("playbook_broken", why));
            }
            if chat.switches.asked(&of, &name).is_some() {
                return Err(busy());
            }
            if off.is_there && draft.playbook(&name).is_some_and(|there| there.sha256 == sha256) {
                // The workspace was not reached yet, so there is nothing to undo.
                chat.is_on(everyone, &of, &name, &off)?;
                return Ok((None, draft));
            }
            chat.switches.asks(&of, &name, true);
            Ok((Some(off), draft))
        });
        let (off, draft) = set.await?;
        let mut asked = None;
        if let Some(Off { text, .. }) = off {
            let trigger = Trigger::new(PlaybookSet { widget: tile.try_into().map_err(|_| none(tile))?, on: true, sha256: Some(Sha256::of(&text)), text: Some(text) });
            let offline = || Refusal::conflict("workspace_offline", "your workspace is offline, so the instructions stay off; switch them on when it is online");
            asked = Some(self.asks_for_switch(account, tile, true, trigger).await.ok_or_else(offline)?);
            self.shows_playbooks(account);
        }
        let (chat, of, name) = (self.clone(), Arc::clone(account), tile.to_owned());
        let seen = self.kit.look_at_all(move |everyone| chat.playbook(everyone, &of, &draft, &name)).await?;
        Ok((seen, asked))
    }

    /// Has the workspace delete one that is off, unless it was asked already: the id of that, if it is there.
    async fn deletes(&self, account: &Arc<str>, tile: &str) -> Option<String> {
        let widget = tile.try_into().ok()?;
        if !self.switches.asks(account, tile, false) {
            return None;
        }
        self.asks_for_switch(account, tile, false, Trigger::new(PlaybookSet { widget, on: false, text: None, sha256: None })).await
    }

    async fn asks_for_switch(&self, account: &Arc<str>, tile: &str, on: bool, trigger: Trigger) -> Option<String> {
        let Ok(asked) = self.workspaces.ask(account, trigger.for_pages(json!({ "widget": tile }))).await else {
            self.switches.answered(account, tile);
            return None;
        };
        let id = asked.id.clone();
        let (chat, of, tile) = (self.clone(), Arc::clone(account), tile.to_owned());
        asked.then(async move |outcome| chat.is_switched(&of, tile, on, outcome.ok && !outcome.timed_out).await);
        Some(id)
    }

    /// The workspace says whether it did it.
    async fn is_switched(&self, account: &Arc<str>, tile: String, on: bool, is_done: bool) {
        let (chat, of) = (self.clone(), Arc::clone(account));
        let set = self.kit.change_all(move |everyone| {
            chat.switches.answered(&of, &tile);
            match Off::of(everyone, &of, &tile)?.filter(|_| is_done) {
                Some(off) if on => return chat.is_on(everyone, &of, &tile, &off),
                Some(off) if off.is_there => Off { is_there: false, ..off }.keep(everyone, &of, &tile)?,
                _ => {}
            }
            chat.has_other_playbooks(everyone, &of);
            Ok(())
        });
        if let Err(refusal) = set.await {
            self.kit.log.warn("playbook-not-kept", &[("error", &refusal)]);
        }
    }

    /// The assistant follows it again, as its person wants.
    fn is_on(&self, everyone: &Everyone<'_>, account: &str, tile: &str, off: &Off) -> Answer<()> {
        if let Some(taken) = Taken::of(everyone, account, tile)?.filter(|taken| taken.sha256 == off.sha256) {
            Taken { agreed_at: Some(everyone.now()), stopped: None, ..taken }.keep(everyone, account, tile)?;
        }
        Off::forget(everyone, account, tile)?;
        self.has_other_playbooks(everyone, account);
        Ok(())
    }

    /// Something else is so of the account's playbooks once this is kept: its pages show that, and what waited may go.
    fn has_other_playbooks(&self, everyone: &Everyone<'_>, account: &str) {
        let (chat, account) = (self.clone(), Arc::<str>::from(account));
        everyone.after(move || {
            chat.shows_playbooks(&account);
            let kit = Arc::clone(&chat.kit);
            kit.work.begin(async move { chat.go_on(&account).await });
        });
    }

    fn shows_playbooks(&self, account: &Arc<str>) {
        // The notices say what the hub switched off by itself.
        for what in ["playbooks", "notices"] {
            self.kit.live.tell(&Topic::Account(Arc::clone(account)), &Event::changed(what));
        }
    }

    /// The account has another draft: what is off and there again goes off again, and what is of no tile goes.
    pub(crate) fn hears_of_draft(&self, stored: &Stored) {
        if stored.view != View::Draft {
            return;
        }
        let (chat, account) = (self.clone(), Arc::clone(&stored.account));
        self.kit.work.begin(async move {
            // It may be yet another one by now.
            let settled = async {
                let draft = chat.boards.current(&account, View::Draft).await?;
                let (settles, of) = (chat.clone(), Arc::clone(&account));
                chat.kit.change_all(move |everyone| settles.settles(everyone, &of, &draft.now())).await
            };
            match settled.await {
                Ok(again) => chat.delete_all(&account, again).await,
                Err(refusal) => chat.kit.log.warn("playbook-not-kept", &[("error", &refusal)]),
            }
        });
    }

    /// Goes by what the workspace has now. The answer is what it has and must not.
    fn settles(&self, everyone: &Everyone<'_>, account: &str, draft: &Board) -> Answer<Vec<String>> {
        let is_gone = |tile: &str| !draft.has(tile) && !self.switches.just_came(account, tile, everyone.now());
        for tile in Taken::all(everyone, account)?.into_keys().filter(|tile| is_gone(tile)) {
            Taken::forget(everyone, account, &tile)?;
        }
        let (mut is_other, mut again) = (false, Vec::new());
        for (tile, off) in Off::all(everyone, account)? {
            if is_gone(&tile) {
                Off::forget(everyone, account, &tile)?;
                is_other = true;
                continue;
            }
            // One that is being switched on may be there before the workspace says so.
            if !draft.has(&tile) || self.switches.asked(account, &tile) == Some(true) {
                continue;
            }
            match draft.playbook(&tile) {
                Some(there) if off.is_there && off.sha256 == there.sha256 => again.push(tile),
                Some(there) => {
                    let is_rewritten = off.is_rewritten || off.sha256 != there.sha256;
                    Off { text: there.text.to_owned(), sha256: there.sha256.to_owned(), is_there: true, is_rewritten, ..off }.keep(everyone, account, &tile)?;
                    again.push(tile);
                    is_other = true;
                }
                None if off.is_there => {
                    Off { is_there: false, ..off }.keep(everyone, account, &tile)?;
                    is_other = true;
                }
                None => {}
            }
        }
        if is_other {
            self.has_other_playbooks(everyone, account);
        }
        Ok(again)
    }

    async fn delete_all(&self, account: &Arc<str>, tiles: Vec<String>) {
        for tile in tiles {
            self.deletes(account, &tile).await;
        }
    }

    /// The account's workspace is there: it has not heard yet what was switched off meanwhile.
    pub(crate) async fn tells_what_is_off(&self, account: &Arc<str>) {
        let of = Arc::clone(account);
        let off = self.kit.look_at_all(move |everyone| Ok(Off::all(everyone, &of)?.into_iter().filter(|(_, off)| off.is_there).map(|(tile, _)| tile).collect()));
        match off.await {
            Ok(off) => self.delete_all(account, off).await,
            Err(refusal) => self.kit.log.warn("playbook-not-kept", &[("error", &refusal)]),
        }
    }

    /// Those of an account that the hub switched off by itself lately, for its person's notices.
    pub(crate) async fn stopped_playbooks(&self, asker: &Asker) -> Answer<Vec<Entry>> {
        if asker.only_waiting {
            return Ok(Vec::new());
        }
        let draft = self.boards.board(&asker.account, View::Draft).await?;
        let of = Arc::clone(&asker.account);
        let (taken, since) = self.kit.look_at_all(move |everyone| Ok((Taken::all(everyone, &of)?, Notice::new_since(everyone.now())))).await?;
        let stopped = taken.iter().filter_map(|(tile, taken)| {
            let (why, at) = taken.stopped.filter(|(_, at)| *at > since)?;
            let title = draft.tiles.get(&**tile)?.manifest.title_in(asker.language);
            let facts = Facts::PlaybookStopped { tile: NoticeTile { widget: tile, title: Some(title) }, why };
            Some(Notice::news(format!("playbook-stopped:{tile}:{at}"), &facts).at(at))
        });
        Ok(stopped.collect())
    }

    /// Switches off what came with ideas that the gallery has no more, or that are hidden.
    pub(crate) async fn switches_off_what_is_gone(&self) -> Answer<()> {
        self.switches.tidy(self.kit.clock.now());
        let chat = self.clone();
        let gone = self.kit.look_at_all(move |everyone| {
            let mut gone = Vec::new();
            for idea in Taken::ideas(everyone)? {
                let why = match chat.idea(everyone, &idea)? {
                    Idea::Listed => continue,
                    Idea::Hidden => Stopped::Hidden,
                    Idea::Gone => Stopped::Dropped,
                };
                gone.extend(Taken::on(everyone, &idea)?.into_iter().map(|(account, tile)| (Arc::<str>::from(account), tile, why)));
            }
            Ok(gone)
        });
        for (account, tile, why) in gone.await? {
            // Somebody may have been faster, or the workspace has none for the tile any more.
            if let Err(refusal) = self.switches_off(&account, &tile, Some(why)).await
                && !matches!(refusal.code(), "no_playbook" | "playbook_busy")
            {
                return Err(refusal);
            }
        }
        Ok(())
    }
}

fn none(tile: &str) -> Refusal {
    Refusal::missing("no_playbook", format!("the tile \"{tile}\" has no instructions for the assistant"))
}

fn busy() -> Refusal {
    Refusal::conflict("playbook_busy", "a switch of these instructions is on its way to your workspace; wait for it")
}

/// Which of an account's tiles have a playbook, on the board of its person.
pub(crate) struct OnBoard(pub Chat);

#[derive(Serialize, JsonSchema)]
struct OnTile {
    /// Whether the assistant goes by the tile's instructions for it. Only where there are some.
    playbook: OnOff,
}

impl Part for OnBoard {
    fn adds<'a>(&'a self, shown: &'a mut Shown) -> BoxFuture<'a, Answer<()>> {
        Box::pin(async {
            if shown.view != View::Draft {
                return Ok(());
            }
            let (chat, account, draft) = (self.0.clone(), Arc::clone(&shown.caller.account), Arc::clone(&shown.board));
            let playbooks =
                self.0.kit.look_at_all(move |everyone| if chat.boards.is_on_hub(everyone, &account)? { Ok(Vec::new()) } else { chat.playbooks(everyone, &account, &draft) });
            for playbook in playbooks.await?.into_iter().filter(|playbook| shown.board.tiles.contains_key(&*playbook.widget)) {
                shown.tiles.entry(playbook.widget).or_default().add(OnTile { playbook: playbook.state });
            }
            Ok(())
        })
    }

    fn says(&self, types: &mut Types<'_>) {
        types.tiles_may_have::<OnTile>();
    }
}
