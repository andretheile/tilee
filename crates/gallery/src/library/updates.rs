//! A tile that was taken gets the newest version of what it was taken from.
//!
//! The person reads first what that changes, from the tile as it is now, which only its workspace knows, to the new version.
//! Their yes names both, so that nothing is written that they did not read, and nothing they changed meanwhile is lost.
//! What a tile holds stays. When they changed the tile, their changes can stay too: the workspace merges both, or their builder
//! does, and what comes of it is seen before the yes. A board on the hub has nobody who could write it, so a tile there is taken anew.

use std::collections::BTreeSet;
use std::sync::Arc;

use axum::http::StatusCode;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_boards::{Board, View};
use tilee_chat::{Came, Playbook};
use tilee_check::ShownProject;
use tilee_kit::secrets::random_id;
use tilee_kit::{Answer, Caller, Refusal};
use tilee_rules::hash::Sha256;
use tilee_rules::manifest::TakenFrom;
use tilee_rules::names::TileName;
use tilee_rules::said::Sentence;
use tilee_rules::taken::{FILE_MAX_BYTES, Facts, File, Tile, merged};
use tilee_rules::triggers::{LibraryUpdate, LibraryUpdateCheck, LibraryUpdateMerge, LibraryUpdatePage, Newer};
use tilee_workbench::projects::{Standing, standing};
use tilee_workspaces::{Outcome, Trigger, Why};

use super::arriving::{Coming, OnItsWay};
use super::changes::{Change, Changes};
use super::entry::{Reader, Shown};
use super::on_board::source;
use super::takes::{Agreed, NotYet, changed, needs_workspace};
use super::{Instructions, Library, Whole};
use crate::ids::Id;

/// What a person says yes to when their tile gets a newer version.
#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "TileUpdateRequest")]
pub struct Yes {
    #[serde(flatten)]
    agreed: Agreed,
    /// The hash of the tile as it was when they read what changes.
    base: Sha256,
    /// The hash of the merged tile that they saw, when their own changes are to stay.
    merged: Option<Sha256>,
    /// The hash of the instructions that the assistant followed then, or null. Missing when none were shown.
    #[serde(default, deserialize_with = "there")]
    #[schemars(with = "Option<Sha256>", extend("null" = true))]
    playbook_base: Option<Option<Sha256>>,
}

/// The two that the builder is to merge, as the person was shown them.
#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "TileMergeRequest")]
pub struct ToMerge {
    /// The hash of the new version.
    hash: Sha256,
    /// The hash of the tile as it was.
    base: Sha256,
}

/// Tells null from nothing at all.
fn there<'de, D: serde::Deserializer<'de>>(from: D) -> Result<Option<Option<Sha256>>, D::Error> {
    Option::deserialize(from).map(Some)
}

/// What an update changes in a tile.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "TileUpdate")]
pub struct Update {
    widget: TileName,
    title: String,
    kind: IsFrom,
    /// The versions. The number of a starter says nothing.
    from: Option<u32>,
    to: Option<u32>,
    #[schemars(with = "Shown<'static>")]
    source: Value,
    #[serde(flatten)]
    changes: Changes,
    /// The scripts that come or change, when somebody else wrote them.
    script_files: Vec<File>,
    project: Option<SetsUp>,
    /// Somebody changed the tile since it was taken. That would be gone with the new version alone.
    edited: bool,
    /// The tile with both, what they changed and what is new. Null when nobody changed it, and when its workspace is too old to
    /// merge them.
    merge: Option<Merge>,
    /// What the yes names: the new version, and the tile as it is.
    hash: String,
    base: String,
    playbook: Option<ShownPlaybook>,
}

/// How far a tile that somebody changed and its new version are one.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "TileUpdateMerge")]
struct Merge {
    /// What came of it. Null while there is something that the builder has to settle.
    tile: Option<Merged>,
    /// The builder merged them.
    by_builder: bool,
    /// The files in which both changed the same.
    both: Vec<String>,
    /// Nobody knows how the tile was when it was taken, so nobody can tell what was changed in it.
    unknown: bool,
    /// The builder has what it needs to merge them.
    laid_out: bool,
}

/// A tile with what its person changed in it and with what is new.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "TileUpdateMerged")]
struct Merged {
    /// What the yes names.
    hash: String,
    /// Where it is shown.
    preview: Option<String>,
    /// What it changes of the tile as it is now.
    changes: Changes,
}

/// What a tile was taken from: something that somebody here offers, a starter, or an idea of a gallery.
#[derive(Clone, Copy, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
enum IsFrom {
    Entry,
    Starter,
    Idea,
}

/// A project of packages that the new version needs otherwise than it is in the workspace.
#[derive(Serialize, JsonSchema)]
#[schemars(inline)]
struct SetsUp {
    change: Change,
    view: ShownProject,
}

/// What becomes of the instructions that the assistant follows for the tile.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "TileUpdatePlaybook")]
struct ShownPlaybook {
    change: Option<Change>,
    before: Option<String>,
    after: Option<String>,
    /// What it follows now is not what came with the tile.
    edited_by_builder: bool,
    /// The text stays, but the project whose commands it names is another one.
    reask: bool,
    /// The person's yes or no is needed.
    asked: bool,
    /// What names the new text, for the yes.
    sha: Option<String>,
    /// What names the text that is followed now, for the yes as well.
    base: Option<String>,
}

/// The newest version of what a tile was taken from.
struct Newest {
    board: Arc<Board>,
    /// What the tile says of where it is from.
    from: TakenFrom,
    whole: Whole,
    /// What is written.
    copy: Tile,
}

/// The same with all that it changes.
struct Next {
    /// What the tile is called now, and what it says of where it is from.
    title: String,
    from: TakenFrom,
    whole: Whole,
    /// What is written, and what there is to compare of it.
    copy: Tile,
    facts: Facts,
    project: Option<SetsUp>,
    playbook: Option<ShownPlaybook>,
    /// What the chat is told of the instructions once the new version is there.
    comes: Option<Comes>,
}

#[derive(Clone, Copy, PartialEq)]
enum Comes {
    /// The person is asked whether their assistant shall follow these.
    Asked,
    Same,
    /// The new version has none. What the builder made of them stays, as the person's own.
    Without {
        is_own: bool,
    },
}

/// A tile and the version that it can get, as a workspace compares them.
fn newer(tile: &TileName, from: &TakenFrom, copy: &Tile) -> Newer {
    Newer { widget: tile.clone(), entry: from.entry.clone(), files: copy.files().to_vec() }
}

impl Library {
    /// What the newest version changes in a tile, before its person says yes.
    pub async fn update(&self, reader: &Reader, tile: &TileName) -> Answer<Update> {
        let next = self.next(reader, tile).await?;
        let (now, both) = self.as_it_is(&reader.account, tile, &next).await?;
        let Next { title, from, whole, copy, facts, project, playbook, .. } = next;
        let changes = Changes::between(&now, &facts);
        let is_strange = whole.is_a_strangers(&reader.account);
        let (kind, is_starter) = match whole.entry.id {
            Id::Starter(_) => (IsFrom::Starter, true),
            Id::Offer(_) | Id::LookOffer(_) => (IsFrom::Entry, false),
            Id::Idea(..) | Id::Project(..) | Id::Look(..) => (IsFrom::Idea, false),
        };
        let merge = both.map(|merged::Told { tile: both, by_builder, both: files, unknown, laid_out }| Merge {
            tile: both.map(|both| Merged { preview: self.preview_of_merged(reader, tile, &both.hash), changes: Changes::between(&now, &both), hash: both.hash }),
            by_builder,
            both: files,
            unknown,
            laid_out,
        });
        let source: Shown<'_> = whole.entry.shown(reader, None, Vec::new(), None);
        Ok(Update {
            widget: tile.clone(),
            title,
            kind,
            from: (!is_starter).then_some(from.version),
            to: (!is_starter).then_some(whole.entry.facts.version),
            source: json!(source),
            script_files: copy.files().iter().filter(|file| is_strange && changes.brings(&file.path)).cloned().collect(),
            changes,
            project,
            edited: from.hash.as_ref() != Some(&now.hash),
            merge,
            hash: facts.hash,
            base: now.hash,
            playbook,
        })
    }

    /// Has the workspace write the newest version of what a tile was taken from, as its person agreed to it.
    pub async fn renew(self: &Arc<Self>, caller: &Caller, reader: &Reader, tile: &TileName, yes: Yes) -> Answer<OnItsWay> {
        let next = self.next(reader, tile).await?;
        let follows = match next.is_agreed(&yes, reader) {
            Ok(follows) => follows,
            Err(NotYet::Changed(why)) => return Err(changed(why)),
            Err(NotYet::Refused(refusal)) => return Err(refusal),
        };
        let turn = self.begins(caller, &next.whole, false).await?;
        let Next { from, whole, copy, comes, .. } = next;
        let version = whole.entry.facts.version;
        let id = random_id();
        let names = json!({ "widget": tile, "entry": from.entry });
        // Left out, they stay as they are.
        let (playbook, playbook_base) = match comes {
            Some(Comes::Asked | Comes::Without { is_own: false }) => (Some(whole.instructions().filter(|_| follows == Some(true))), Some(yes.playbook_base.flatten())),
            _ => (None, None),
        };
        let update = LibraryUpdate {
            widget: tile.clone(),
            entry: from.entry,
            version,
            base: yes.base,
            files: copy.files().to_vec(),
            merged: yes.merged,
            project: whole.runs(),
            playbook,
            playbook_base,
        };
        let trigger = Trigger::new(update).known_as(&id).for_pages(names.clone());
        let whole = Arc::new(whole);
        let coming = Coming { id: id.clone(), whole: &whole, language: reader.language, is_newer: true };
        let (workspaces, tile, of) = (self.workspaces.clone(), tile.clone(), Arc::clone(&whole));
        let sends = async move {
            let asked = workspaces.ask(turn.account(), trigger).await?;
            Ok(async move {
                let is_there = asked.outcome().await.ok;
                if let Some(comes) = comes.filter(|_| is_there) {
                    let _going = turn.library().kit.work.going();
                    turn.library().updated(turn.account(), &of, &tile, comes, follows == Some(true)).await;
                }
                is_there
            })
        };
        let (workspaces, account) = (self.workspaces.clone(), Arc::clone(&caller.account));
        self.arrives(caller, coming, sends, move |why| workspaces.gives_up::<LibraryUpdate>(&account, &id, names, why)).await
    }

    /// Gives the builder of a tile's person what it needs to merge the tile with its new version, as they were shown both.
    pub async fn lay_out(&self, reader: &Reader, tile: &TileName, ToMerge { hash, base }: &ToMerge) -> Answer<()> {
        let next = self.next(reader, tile).await?;
        if next.facts.hash != **hash {
            return Err(changed("what this tile was taken from changed since the update was shown; show it again".into()));
        }
        let ask = Trigger::new(LibraryUpdateMerge { newer: newer(tile, &next.from, &next.copy), base: base.clone() });
        self.is_done(&reader.account, ask).await.map(drop)
    }

    /// The page of a tile of this account that is merged with its newest version, when its hash still begins so.
    pub(super) async fn merged_page(&self, account: &Arc<str>, tile: &TileName, hash: &str) -> Answer<Option<String>> {
        #[derive(Deserialize)]
        struct Shows {
            merged: Option<Page>,
        }
        #[derive(Deserialize)]
        struct Page {
            hash: Sha256,
            page: String,
        }
        // What cannot be updated any more has no such page either.
        let Ok(Newest { from, copy, .. }) = self.newest(account, tile).await else { return Ok(None) };
        let ask = Trigger::new(LibraryUpdatePage { newer: newer(tile, &from, &copy) }).only_asks().wakes(Why::Take);
        let Shows { merged } = self.workspaces.ask_for(account, ask).await?;
        Ok(merged.filter(|merged| merged.hash.starts_with(hash) && merged.page.len() <= FILE_MAX_BYTES).map(|merged| merged.page))
    }

    /// The newest version of what a tile was taken from.
    async fn newest(&self, account: &Arc<str>, name: &TileName) -> Answer<Newest> {
        let board = self.boards.board(account, View::Draft).await?;
        let no_source = || Refusal::missing("no_source", "this tile has no record of where it was taken from, so it cannot be updated");
        let (id, from) = board.tiles.get(name).and_then(source).map(|(id, from)| (id, from.clone())).ok_or_else(no_source)?;
        let gone = || Refusal::new(StatusCode::GONE, "source_gone", "what this tile was taken from is not in the gallery any more");
        let whole = self.stock.whole(id).await?.ok_or_else(gone)?;
        let copy = whole.copy(&self.stock.sources).ok_or_else(gone)?;
        Ok(Newest { board, from, whole, copy })
    }

    /// The newest version for a tile of the reader's, if there is one that they do not have.
    async fn next(&self, reader: &Reader, name: &TileName) -> Answer<Next> {
        let account = &reader.account;
        if self.is_on_hub(account).await? {
            return Err(needs_workspace("an update of a tile is made in a workspace; this board lives on the hub"));
        }
        let Newest { board, from, whole, copy } = self.newest(account, name).await?;
        let facts = copy.facts();
        let is_newer = match whole.entry.id {
            Id::Starter(_) => from.hash.as_ref() != Some(&facts.hash),
            _ => whole.entry.facts.version > from.version,
        };
        if !is_newer {
            return Err(Refusal::conflict("nothing_newer", "this tile has the newest version of what it was taken from"));
        }
        let project = self.sets_up(reader, &whole).await?;
        let (playbook, comes) = self.follows_then(account, name, &board, &whole, project.is_some()).await?;
        let title = board.tiles.get(name).map(|tile| tile.manifest.title_in(reader.language).to_owned()).unwrap_or_default();
        Ok(Next { title, from, whole, copy, facts, project, playbook, comes })
    }

    /// What has to be done in the workspace for the project of a new version.
    async fn sets_up(&self, reader: &Reader, whole: &Whole) -> Answer<Option<SetsUp>> {
        let Some(project) = whole.project.as_ref().map(|project| project.to(reader.language).clone()) else { return Ok(None) };
        let shown = project.shown();
        let look = self.kit.look(&reader.account, move |own| {
            let hosts = |project: &tilee_check::Project| project.hosts.iter().map(ToString::to_string).collect::<BTreeSet<_>>();
            Ok(match standing(own, &project.name)? {
                Standing::Packages { project: there, .. } if there.packages.lock().sha256() == project.packages.lock().sha256() && hosts(&there) == hosts(&project) => None,
                Standing::Packages { .. } => Some(Change::Changed),
                Standing::None => Some(Change::Added),
                Standing::Repository => {
                    let why = format!("your workspace has a project named {0} from a repository; this version of the tile sets up one of that name from packages", &*project.name);
                    return Err(Refusal::conflict("project_in_the_way", why));
                }
            })
        });
        let change = look.await?;
        self.may_set_up(&reader.account, change.is_some()).await?;
        Ok(change.map(|change| SetsUp { change, view: shown }))
    }

    /// What becomes of the instructions for the assistant. Only those that came from the gallery are changed or go: what the
    /// builder wrote for a tile from elsewhere stays.
    async fn follows_then(&self, account: &Arc<str>, tile: &TileName, board: &Board, whole: &Whole, is_other_project: bool) -> Answer<(Option<ShownPlaybook>, Option<Comes>)> {
        let after = whole.instructions();
        let (chat, of, name) = (self.chat.clone(), Arc::clone(account), tile.clone());
        let Playbook { from, off, is_switching } = self.kit.look_at_all(move |everyone| chat.playbook_of(everyone, &of, &name)).await?;
        if after.is_none() && from.is_none() {
            return Ok((None, None));
        }
        if is_switching {
            let why = "a switch of this tile's instructions for the assistant is on its way to your workspace; wait for it";
            return Err(Refusal::conflict("playbook_busy", why));
        }
        let there = board.playbook(tile);
        let is_off = off.is_some();
        // What is off is what the person reads, and the workspace does not have it.
        let before = off.or_else(|| there.as_ref().map(|there| (there.text.to_owned(), there.sha256.to_owned())));
        let is_edited = before.as_ref().is_some_and(|(_, sha256)| from.as_ref().map(|from| &from.sha256) != Some(sha256));
        let change = match (&before, &after) {
            (None, Some(_)) => Some(Change::Added),
            (Some(_), None) => Some(Change::Removed),
            (Some((_, before)), Some(after)) if **before != *after.sha256 => Some(Change::Changed),
            _ => None,
        };
        let reask = change.is_none() && after.is_some() && is_other_project && !is_off;
        let asked = after.is_some() && (change.is_some() || reask);
        let comes = match (&after, &before) {
            _ if asked => Some(Comes::Asked),
            (None, Some(_)) => Some(Comes::Without { is_own: is_edited }),
            // The builder took them away already.
            (None, None) => Some(Comes::Without { is_own: false }),
            (Some(_), _) => from.is_some().then_some(Comes::Same),
        };
        let base = there.map(|there| there.sha256.to_owned());
        let shown = (change.is_some() || reask).then(|| ShownPlaybook {
            change,
            before: before.map(|(text, _)| text),
            after: after.as_ref().map(|after| after.text.to_owned()),
            edited_by_builder: is_edited,
            reask,
            asked,
            sha: after.map(|after| after.sha256.to_string()),
            base,
        });
        Ok((shown, comes))
    }

    /// What a tile is made of at this moment, which its workspace says, and how far it and the new version are one when
    /// somebody changed it.
    async fn as_it_is(&self, account: &Arc<str>, tile: &TileName, Next { from, copy, .. }: &Next) -> Answer<(Facts, Option<merged::Told>)> {
        let ask = Trigger::new(LibraryUpdateCheck { newer: newer(tile, from, copy) }).only_asks().wakes(Why::Take);
        let outcome = self.is_done(account, ask).await?;
        let (now, both) = (outcome.said("tile"), outcome.said("merged"));
        Ok((now.ok_or_else(|| refused(outcome.message))?, both))
    }

    /// Asks a workspace for something. What it refuses is refused here in its words.
    async fn is_done(&self, account: &str, ask: Trigger) -> Answer<Outcome> {
        let outcome = self.workspaces.ask(account, ask).await?.outcome().await;
        if outcome.timed_out {
            return Err(Refusal::workspace_offline());
        }
        if outcome.ok { Ok(outcome) } else { Err(refused(outcome.message)) }
    }

    /// Tells the chat what became of the instructions of a tile that has a new version now.
    async fn updated(&self, account: &Arc<str>, whole: &Whole, tile: &TileName, comes: Comes, is_agreed: bool) {
        let (chat, of, tile, idea) = (self.chat.clone(), Arc::clone(account), tile.clone(), whole.entry.id.to_string());
        let (version, after) = (whole.entry.facts.version.into(), whole.instructions().map(|Instructions { text, sha256 }| (text.to_owned(), sha256)));
        let noted = self.kit.change_all(move |everyone| {
            let came = match (comes, &after) {
                (Comes::Asked, Some((text, sha256))) => Came::Shown { idea: &idea, version, text, sha256, is_agreed },
                (Comes::Without { is_own }, _) => Came::Without { is_own },
                (Comes::Asked | Comes::Same, _) => Came::Same { version },
            };
            chat.playbook_came(everyone, &of, &tile, came)
        });
        if let Err(error) = noted.await {
            self.kit.log.warn("library.take-answer", &[("account", &format_args!("@{account}")), ("error", &error)]);
        }
    }
}

fn refused(Sentence { text, said }: Sentence) -> Refusal {
    let refusal = Refusal::new(StatusCode::UNPROCESSABLE_ENTITY, "refused", text);
    match said {
        Some(said) => refusal.saying(said),
        None => refusal,
    }
}

impl Next {
    /// Whether the person said yes to this version as it is. Says whether their assistant is to follow the instructions
    /// that they were asked about, if they were.
    fn is_agreed(&self, Yes { agreed, playbook_base, .. }: &Yes, reader: &Reader) -> Result<Option<bool>, NotYet> {
        if agreed.hash.as_deref() != Some(&*self.facts.hash) {
            return Err(NotYet::Changed("what this tile was taken from changed since the update was shown; show it again".into()));
        }
        if self.copy.has_script() && self.whole.is_a_strangers(&reader.account) && agreed.script.is_none() {
            let why = "this version brings a script by someone else; show it, and update with \"script\": \"seen\"";
            return Err(Refusal::conflict("script_not_seen", why).into());
        }
        if let Some(SetsUp { view, .. }) = &self.project
            && agreed.project.as_deref() != Some(&*view.digest)
        {
            return Err(NotYet::Changed("the project this version sets up is not the one shown; show the update again".into()));
        }
        let Some(playbook) = &self.playbook else { return Ok(None) };
        let follows = playbook.sha.as_ref().filter(|_| playbook.asked).map(|sha| agreed.follows(sha)).transpose()?.flatten();
        if playbook_base.is_none() || (playbook.asked && follows.is_none()) {
            let show = "show them, and update with \"playbook\": their SHA-256 for the person's yes, or \"no\", and \"playbookBase\"";
            return Err(Refusal::conflict("playbook_not_seen", format!("this update changes the instructions for the assistant; {show}")).into());
        }
        Ok(follows)
    }
}
