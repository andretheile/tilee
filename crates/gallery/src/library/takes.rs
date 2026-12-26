//! Taking something from the library: a tile of it comes on the person's board, as a copy that is theirs.
//!
//! The person agrees to what they were shown and to nothing else. So a yes names the version, and of what a stranger made
//! also the files with their script, the project that is set up for it, and what the assistant would follow. When any of it
//! is another one by now, nothing is taken, and the page shows it anew.
//!
//! An account takes one thing at a time, and so many in an hour: what waits for a workspace is in memory.

use std::borrow::Cow;
use std::collections::HashMap;
use std::collections::hash_map::Entry;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use axum::Json;
use axum::http::StatusCode;
use axum::response::{IntoResponse as _, Response};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::{Map, json};
use tilee_boards::origins::Origin;
use tilee_boards::{Changed, Edit, Take};
use tilee_chat::Came;
use tilee_kit::secrets::random_id;
use tilee_kit::{Answer, Caller, Refusal, Time, moment};
use tilee_rules::hash::Sha256;
use tilee_rules::manifest::TakenFrom;
use tilee_rules::names::TileName;
use tilee_rules::taken::Tile;
use tilee_workspaces::{Need, When, Why};

use super::arriving::Coming;
use super::entry::{Of, Reader};
use super::offers::Offers;
use super::{Library, Sources, Whole};
use crate::followed::{Kept, judge_again};
use crate::ids::Id;

/// What a person was shown of what they take, and says yes to.
#[derive(Debug, Default, Deserialize, JsonSchema)]
pub struct Agreed {
    /// The files that a take writes.
    pub hash: Option<Sha256>,
    /// The script that somebody else wrote.
    pub script: Option<Seen>,
    /// The project of packages that is set up.
    pub project: Option<Sha256>,
    pub playbook: Option<Follows>,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
pub enum Seen {
    Seen,
}

/// Whether the assistant is to follow the instructions that come with a tile.
#[derive(Debug, PartialEq, Eq, Deserialize, JsonSchema)]
#[schemars(inline)]
#[serde(untagged, expecting = "playbook is the SHA-256 of the instructions shown, or \"no\"")]
pub enum Follows {
    /// These, which the person read.
    These(Sha256),
    Not(No),
}

#[derive(Debug, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
pub enum No {
    No,
}

/// How a copy is to stand on the board.
pub struct Wanted {
    /// What it is called, if that is free.
    pub name: Option<TileName>,
    /// Whether it is on the board at once, and not only there.
    pub place: bool,
    /// Nobody asked for it: everybody gets it ([`super::given`]).
    pub is_given: bool,
}

/// Why nothing is taken yet.
pub enum NotYet {
    /// It is not what the person was shown, so they are shown it anew.
    Changed(Cow<'static, str>),
    Refused(Refusal),
}

impl From<Refusal> for NotYet {
    fn from(refusal: Refusal) -> Self {
        Self::Refused(refusal)
    }
}

/// The accounts that take something at this moment.
#[derive(Default)]
pub struct Takes(Mutex<HashMap<Arc<str>, Taking>>);

struct Taking {
    entry: String,
    since: Time,
    is_on_hub: bool,
}

impl Takes {
    fn table(&self) -> MutexGuard<'_, HashMap<Arc<str>, Taking>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn is_taking(&self, account: &str, entry: &str) -> bool {
        self.table().get(account).is_some_and(|taking| taking.entry == entry)
    }

    /// What workspaces are used for by it, of all accounts or of one.
    pub fn needs(&self, only: Option<&Arc<str>>) -> Vec<Need> {
        let table = self.table();
        let there = table.iter().filter(|(account, taking)| !taking.is_on_hub && only.is_none_or(|only| only == *account));
        let needs = there.map(|(account, Taking { entry, since, .. })| Need {
            account: Arc::clone(account),
            when: When::Now,
            what: format!("a take waits for the workspace's answer ({entry}, since {})", moment(Some(&since.to_string()))),
        });
        needs.collect()
    }
}

/// An account takes something until this is dropped.
pub struct Turn {
    library: Arc<Library>,
    account: Arc<str>,
    /// Its person did not ask for what comes.
    is_given: bool,
}

impl Turn {
    pub fn library(&self) -> &Library {
        &self.library
    }

    pub fn account(&self) -> &Arc<str> {
        &self.account
    }

    /// Waits until the copy is on the board, and notes it: whether it is.
    async fn brings(self, changed: Changed, whole: Arc<Whole>, follows: Option<bool>) -> bool {
        let Some(tile) = changed.tile().await else { return false };
        let _going = self.library.kit.work.going();
        if self.is_given {
            self.library.was_given(&self.account, Some(tile)).await;
        } else {
            self.library.arrived(&self.account, &whole, &tile, follows).await;
        }
        true
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        self.library.takes.table().remove(&self.account);
    }
}

impl Agreed {
    /// Whether the person says yes to these instructions, or no; `None` when they said nothing of any.
    pub fn follows(&self, sha256: &str) -> Result<Option<bool>, NotYet> {
        match &self.playbook {
            None => Ok(None),
            Some(Follows::Not(_)) => Ok(Some(false)),
            Some(Follows::These(these)) if **these == *sha256 => Ok(Some(true)),
            Some(Follows::These(_)) => Err(NotYet::Changed("the instructions for the assistant are not the ones shown; show them again before it is taken".into())),
        }
    }
}

impl Whole {
    /// Who it is from, as a copy of it says.
    fn from<'a>(&'a self, sources: &'a Sources) -> &'a str {
        match &self.entry.of {
            Of::Gallery(_, host) => self.entry.facts.credit.as_deref().or(host.as_deref()).unwrap_or(&sources.product),
            Of::Account(_) | Of::Product => &self.entry.by,
        }
    }

    /// What a take writes. The copy says where it is from, so that it hears of a newer version.
    pub(super) fn copy(&self, sources: &Sources) -> Option<Tile> {
        let mut from = TakenFrom::new(self.entry.id.to_string(), self.entry.facts.version, self.from(sources));
        if let Of::Gallery(..) = self.entry.of {
            from.project = self.project.as_ref().and_then(|project| project.en.gallery_version);
        }
        Tile::of_folder(self.files.iter().cloned()).recorded(from)
    }

    /// Whether somebody whom this account does not know as itself or as the server wrote its script.
    pub(super) fn is_a_strangers(&self, account: &str) -> bool {
        match &self.entry.of {
            Of::Account(owner) => **owner != *account,
            Of::Product => false,
            Of::Gallery(..) => true,
        }
    }

    fn origin(&self, sources: &Sources) -> Origin {
        let entry = self.entry.id.to_string();
        match &self.entry.of {
            Of::Product => Origin::Starter { entry },
            Of::Account(owner) => Origin::Entry { entry, by: Some(self.entry.by.clone()), account: Some(owner.to_string()) },
            Of::Gallery(..) => Origin::Entry { entry, by: Some(self.from(sources).to_owned()), account: None },
        }
    }

    /// Whether a person agreed to all that comes with it, as far as it is not theirs. `tile` is what a take writes. Says
    /// whether their assistant is to follow the instructions that come with it, if any do.
    fn is_agreed(&self, agreed: &Agreed, tile: &Tile, reader: &Reader, is_on_hub: bool) -> Result<Option<bool>, NotYet> {
        let (this, someone) = if let Of::Gallery(..) = self.entry.of { ("idea", "someone outside this server") } else { ("entry", "someone else") };
        let refuse = |code, why: String| Err(NotYet::Refused(Refusal::conflict(code, why)));
        let is_strange = tile.has_script() && self.is_a_strangers(&reader.account);
        if is_strange && agreed.script.is_none() {
            return refuse("script_not_seen", format!("this {this} brings a script by {someone}; show it, and take it with \"script\": \"seen\""));
        }
        if let Some(project) = self.project.as_ref().map(|project| project.to(reader.language)) {
            match &agreed.project {
                Some(yes) if **yes == *project.yes() => {}
                Some(_) => return Err(NotYet::Changed("the project this tile sets up is not the one shown; show it again before it is taken".into())),
                None => {
                    let show = "show what will be installed and reached, and take it with \"project\": the digest of the project shown";
                    return refuse("project_not_seen", format!("this {this} goes with a project of packages; {show}"));
                }
            }
        }
        // Only a workspace has an assistant.
        let follows = match self.instructions().filter(|_| !is_on_hub) {
            None => None,
            Some(instructions) => {
                let follows = agreed.follows(&instructions.sha256)?;
                if follows.is_none() {
                    let show = "show them, and take it with \"playbook\": their SHA-256 for the person's yes, or \"no\"";
                    return refuse("playbook_not_seen", format!("this {this} brings instructions for the assistant; {show}"));
                }
                follows
            }
        };
        // A gallery may change files and keep the version, and the script that was read has to be the one that runs.
        let is_named = agreed.hash.as_ref().map(|hash| **hash == *tile.hash());
        if is_named == Some(false) || (is_named.is_none() && tile.has_script() && matches!(self.entry.of, Of::Gallery(..))) {
            return Err(NotYet::Changed("the files of the entry are not the ones shown; show it again before it is taken".into()));
        }
        Ok(follows)
    }
}

impl Library {
    /// Puts a copy of something on the person's board. They were shown `version` of it. The answer is that of the board;
    /// what is done after it is done also when nobody waits.
    pub async fn take(self: &Arc<Self>, caller: &Caller, reader: &Reader, id: Id, (version, agreed): (u32, &Agreed), Wanted { name, place, is_given }: Wanted) -> Answer<Response> {
        let whole = self.stock.whole(id).await?.ok_or_else(unknown_entry)?;
        let tile = whole.copy(&self.stock.sources).ok_or_else(unknown_entry)?;
        let is_on_hub = self.is_on_hub(&caller.account).await?;
        if is_on_hub && (tile.has_script() || whole.project.is_some()) {
            return Err(needs_workspace("this tile includes a script and needs an AI of your own, which Settings, Where your AI runs, sets up"));
        }
        let is_agreed = if version == whole.entry.facts.version {
            whole.is_agreed(agreed, &tile, reader, is_on_hub)
        } else {
            Err(NotYet::Changed(format!("the entry is at version {} now; show it again before it is taken", whole.entry.facts.version).into()))
        };
        let follows = match is_agreed {
            Ok(follows) => follows,
            Err(NotYet::Refused(refusal)) => return Err(refusal),
            Err(NotYet::Changed(why)) => return Err(changed(why).beside("entry", self.show_whole(&whole, reader).await?)),
        };
        if is_on_hub {
            // A workspace judges the same itself before it writes anything.
            Tile::read(tile.files().to_vec(), |_| false).map_err(|why| refused(format!("this tile cannot be taken: {why}")))?;
        }
        self.may_set_up(&caller.account, whole.project.is_some()).await?;
        let mut turn = self.begins(caller, &whole, is_on_hub).await?;
        if is_given {
            self.may_be_given(&caller.account).await?;
            turn.is_given = true;
        }
        let mut besides = Map::new();
        if follows == Some(true) {
            besides.insert("playbook".to_owned(), json!(whole.instructions()));
        }
        besides.extend(whole.runs().map(|project| ("project".to_owned(), project)));
        let id = random_id();
        let take = Take {
            id: id.clone(),
            origin: whole.origin(&self.stock.sources),
            version,
            title: whole.entry.facts.words.to(reader.language).title.clone(),
            name: name.unwrap_or_else(|| whole.entry.name.clone()),
            files: tile.files().to_vec(),
            place,
            besides,
        };
        if is_on_hub {
            let changed = self.boards.change(caller, Edit::Take(take)).await?;
            let answer = changed.answer();
            turn.brings(changed, Arc::new(whole), follows).await;
            return Ok(answer.into_response());
        }
        let whole = Arc::new(whole);
        let coming = Coming { id, whole: &whole, language: reader.language, is_newer: false };
        let (boards, by, asked, of) = (self.boards.clone(), caller.clone(), take.clone(), Arc::clone(&whole));
        let sends = async move { boards.change(&by, Edit::Take(asked)).await.map(|changed| turn.brings(changed, of, follows)) };
        let (boards, account) = (self.boards.clone(), Arc::clone(&caller.account));
        let on_its_way = self.arrives(caller, coming, sends, move |why| boards.gives_up(&account, &take, why)).await?;
        Ok((StatusCode::ACCEPTED, Json(on_its_way)).into_response())
    }

    /// Refuses a project for a workspace in which it would run as the person's agents do.
    pub(super) async fn may_set_up(&self, account: &str, sets_up: bool) -> Answer<()> {
        if sets_up && !self.workbench.is_protected(account).await? {
            return Err(Refusal::conflict(
                "not_protected",
                "this tile runs a project, which needs a workspace with separate users; it needs an update by your administrator first",
            ));
        }
        Ok(())
    }

    /// Begins to take something that its person agreed to, unless they take something already, their workspace is not
    /// there, or it turns out now that nobody may have it.
    pub(super) async fn begins(self: &Arc<Self>, caller: &Caller, whole: &Whole, is_on_hub: bool) -> Answer<Turn> {
        let account = &caller.account;
        match self.takes.table().entry(Arc::clone(account)) {
            Entry::Occupied(_) => {
                return Err(Refusal::conflict("take_pending", "a take or an update of this account is still on its way to the workspace; wait for its answer"));
            }
            Entry::Vacant(free) => _ = free.insert(Taking { entry: whole.entry.id.to_string(), since: self.kit.clock.now(), is_on_hub }),
        }
        let turn = Turn { library: Arc::clone(self), account: Arc::clone(account), is_given: false };
        let of = Arc::clone(account);
        self.kit.look_at_all(move |everyone| Offers::of(everyone).may_take(&of)).await?;
        if !is_on_hub {
            self.workspaces.wake(account, Why::Take).await;
            if !self.workspaces.is_there(account) {
                return Err(Refusal::workspace_offline());
            }
        }
        if !whole.of_gallery.is_empty() {
            self.judge.may(account, self.kit.clock.now())?;
        }
        for (kind, there) in &whole.of_gallery {
            let problems = judge_again(&self.kit, *kind, there).await?;
            if !problems.is_empty() {
                return Err(refused("this idea does not pass its check now and is gone from the gallery; nothing was taken").beside("problems", problems));
            }
        }
        let by = caller.clone();
        let counted = self.kit.change_all(move |everyone| {
            by.still(everyone)?;
            Offers::of(everyone).takes(&by.account)
        });
        counted.await.map(|()| turn)
    }

    /// Notes that a copy of something is on somebody's board.
    async fn arrived(&self, account: &Arc<str>, whole: &Whole, tile: &TileName, follows: Option<bool>) {
        let (chat, of, id, tile) = (self.chat.clone(), Arc::clone(account), whole.entry.id.clone(), tile.clone());
        let playbook = follows.zip(whole.instructions()).map(|(follows, playbook)| (follows, playbook.text.to_owned(), playbook.sha256));
        let version = whole.entry.facts.version;
        let noted = self.kit.change_all(move |everyone| {
            if let Some((is_agreed, text, sha256)) = &playbook {
                let came = Came::Shown { idea: &id.to_string(), version: version.into(), text, sha256, is_agreed: *is_agreed };
                chat.playbook_came(everyone, &of, &tile, came)?;
            }
            match &id {
                Id::Idea(gallery, name) => Kept::of(everyone).was_taken(gallery, name)?,
                id => Offers::of(everyone).was_taken(id, &of)?,
            }
            Ok(())
        });
        if let Err(error) = noted.await {
            self.kit.log.warn("library.take-answer", &[("account", &format_args!("@{account}")), ("error", &error)]);
        }
    }
}

pub fn unknown_entry() -> Refusal {
    Refusal::missing("unknown_entry", "there is no such entry in the library")
}

pub fn changed(why: Cow<'static, str>) -> Refusal {
    Refusal::conflict("changed", why)
}

pub fn needs_workspace(why: &'static str) -> Refusal {
    Refusal::conflict("needs_workspace", why)
}

fn refused(why: impl Into<Cow<'static, str>>) -> Refusal {
    Refusal::new(StatusCode::UNPROCESSABLE_ENTITY, "entry_refused", why)
}
