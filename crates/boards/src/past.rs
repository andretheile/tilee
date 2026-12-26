//! The earlier states of a board, as its page shows them, and which of them somebody means who goes back to one. Of a board
//! that the hub keeps itself they are what its changes left; of any other they are the commits that its workspace told of.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use indexmap::IndexMap;
use schemars::JsonSchema;
use serde::Serialize;
use tilee_history::{History, State};
use tilee_kit::{Answer, Refusal, Time};
use tilee_rules::Language;
use tilee_rules::names::TileName;
use tilee_rules::snapshot::{Path, TileFile};
use tilee_workspaces::Status;

use crate::commits::{ByTile, Commit, Commits, Cut, Few, Removed, Sha, TileCommit, When};
use crate::edit::Plan;
use crate::texts::{TileTexts, described};
use crate::{Boards, View, aside, fault};

/// The states of a board, the newest first.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "HistoryResponse")]
pub(crate) struct Past {
    head: Option<Sha>,
    commits: Vec<Commit>,
    /// The tiles that are gone and can be brought back.
    removed_widgets: IndexMap<TileName, Removed>,
    workspace: Status,
}

/// The states of a tile, the newest first.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "WidgetHistoryResponse")]
pub(crate) struct TilePast {
    widget: TileName,
    /// In the account's language.
    title: String,
    on_board: bool,
    /// The form of the contents that the tile reads now.
    data_version: Option<u32>,
    commits: Vec<TileCommit>,
}

impl TilePast {
    /// The state that the tile is in, by its commit.
    pub(crate) fn newest(self) -> Option<String> {
        self.commits.into_iter().next().map(|commit| commit.sha.0)
    }
}

/// A state that changed the files of a tile.
struct Version<'a> {
    state: &'a State,
    /// It removed the tile.
    is_gone: bool,
}

/// Where the account's board is, for its history.
struct Stands {
    is_on_hub: bool,
    language: Language,
    workspace: Status,
}

impl Boards {
    pub(crate) async fn past(&self, account: &Arc<str>) -> Answer<Past> {
        let Stands { is_on_hub, language, workspace } = self.stands(account).await?;
        if !is_on_hub {
            let commits = Commits::of(self, account).await?;
            let Some(Commits { head, commits, removed_widgets, .. }) = commits else {
                return Ok(Past { head: None, commits: Vec::new(), removed_widgets: IndexMap::new(), workspace });
            };
            let removed_widgets = removed_widgets.map(|ByTile(tiles)| tiles).unwrap_or_default();
            return Ok(Past { head: Some(head), commits: commits.0, removed_widgets, workspace });
        }
        let states = self.states(account, move |history, account, states| Ok((removed(history, account, &states, language)?, states)));
        let (removed_widgets, states) = states.await?;
        let commit = |state: &State| Commit {
            sha: Sha(state.id.clone()),
            message: Cut(state.message.clone()),
            at: When(state.at.clone()),
            author: Cut(state.author.clone()),
            widgets: Some(Few(state.widgets.iter().filter_map(|tile| tile.as_str().try_into().ok()).collect())),
        };
        Ok(Past { head: states.first().map(|state| Sha(state.id.clone())), commits: states.iter().map(commit).collect(), removed_widgets, workspace })
    }

    pub(crate) async fn past_of(&self, account: &Arc<str>, tile: TileName) -> Answer<TilePast> {
        let Stands { is_on_hub, language, .. } = self.stands(account).await?;
        let (commits, removed) = if is_on_hub {
            let of = tile.clone();
            self.states(account, move |history, account, states| commits_of(history, account, &states, &of, language)).await?
        } else {
            Commits::of(self, account).await?.map(|commits| commits.of_tile(&tile)).unwrap_or_default()
        };
        let Some(last) = commits.first().map(|commit| commit.data_version) else { return Err(unknown(&tile)) };
        if let Some(removed) = removed {
            return Ok(TilePast { widget: tile, title: removed.title.0, on_board: false, data_version: None, commits });
        }
        let (draft, published) = (self.board(account, View::Draft).await?, self.board(account, View::Published).await?);
        let manifest = [draft, published].iter().find_map(|board| Some(board.tiles.get(&tile)?.manifest.clone()));
        let title = manifest.as_ref().map_or_else(|| tile.to_string(), |manifest| manifest.title_in(language).to_owned());
        Ok(TilePast { widget: tile, title, on_board: true, data_version: manifest.map(|manifest| manifest.data_version).or(last), commits })
    }

    /// Of these tiles of a workspace those that were changed between two moments, each its own: its earlier version was
    /// another one, and there is one to go back to.
    pub async fn changed_between(&self, account: &str, tiles: BTreeMap<TileName, (Time, Time)>) -> Answer<BTreeSet<TileName>> {
        if tiles.is_empty() {
            return Ok(BTreeSet::new());
        }
        let Some(ByTile(commits)) = Commits::of(self, account).await?.and_then(|commits| commits.widgets) else { return Ok(BTreeSet::new()) };
        let is_changed = |(tile, (after, until)): &(TileName, (Time, Time))| {
            // The last one is the oldest that is known, which changed nothing.
            let changes = commits.get(tile).and_then(|Few(commits)| commits.split_last()).map(|(_, changes)| changes).unwrap_or_default();
            changes.iter().filter_map(|commit| commit.at.time()).any(|at| at > *after && at <= *until)
        };
        Ok(tiles.into_iter().filter(is_changed).map(|(tile, _)| tile).collect())
    }

    /// The commit of a workspace that `asked` names: all of it, or its first seven characters or more where they name one
    /// alone.
    pub(crate) async fn commit(&self, account: &Arc<str>, asked: &str, tile: Option<&TileName>) -> Answer<String> {
        let commits = Commits::of(self, account).await?;
        let shas: Vec<_> = match tile {
            None => commits.into_iter().flat_map(|commits| commits.commits.0).map(|commit| commit.sha.0).collect(),
            Some(tile) => {
                let shas: Vec<_> = commits.into_iter().flat_map(|commits| commits.of_tile(tile).0).map(|commit| commit.sha.0).collect();
                if shas.is_empty() {
                    return Err(unknown(tile));
                }
                shas
            }
        };
        let of = tile.map(|tile| format!(" of widget \"{tile}\"")).unwrap_or_default();
        named(&shas, asked).map(|at| shas[at].clone()).ok_or_else(|| unknown_commit(format!("the history{of} has no commit {asked}")))
    }

    /// The change of a board on the hub that goes back to a state of it.
    pub(crate) async fn back_to(&self, account: &Arc<str>, asked: String, tile: Option<TileName>) -> Answer<Plan> {
        self.states(account, move |history, account, states| {
            let text = |hash: &String| -> Answer<Arc<str>> {
                let text = history.text(account, hash).map_err(fault)?;
                Ok(text.ok_or_else(|| Refusal::conflict("history_unreadable", "that state of the board cannot be read any more"))?.into())
            };
            let Some(tile) = tile else {
                let ids: Vec<_> = states.iter().map(|state| &state.id).collect();
                let state = &states[named(&ids, &asked).ok_or_else(|| unknown_commit(format!("the history has no state {asked}")))?];
                let files = state.files.iter().filter_map(|(path, hash)| Some((Path::read(path)?, hash)));
                return Ok(Plan::restore(state, files.map(|(path, hash)| Ok((path, text(hash)?))).collect::<Answer<BTreeMap<_, _>>>()?));
            };
            let versions = versions(&states, &tile);
            let ids: Vec<_> = versions.iter().map(|version| &version.state.id).collect();
            let at = named(&ids, &asked).ok_or_else(|| unknown_commit(format!("the history of widget \"{tile}\" has no state {asked}")))?;
            // By the state that removed it, the last one that had it is meant.
            let version = versions[at..].iter().find(|version| !version.is_gone);
            let state = version.ok_or_else(|| unknown_commit(format!("widget \"{tile}\" has no version at or before that state")))?.state;
            let [manifest, page] = files_of(state, &tile).map(|hash| hash.map(text).transpose());
            Ok(Plan::restore_tile(tile, versions[at].state, state, TileTexts { manifest: manifest?, page: page? }))
        })
        .await
    }

    async fn stands(&self, account: &Arc<str>) -> Answer<Stands> {
        let (boards, account) = (self.clone(), Arc::clone(account));
        let look = self.0.kit.look_at_all(move |everyone| {
            let is_on_hub = boards.is_on_hub(everyone, &account)?;
            Ok(Stands { is_on_hub, language: everyone.language(&account)?, workspace: boards.0.workspaces.status(everyone, &account)? })
        });
        look.await
    }

    /// Reads something of the states of a board on the hub, the newest first.
    async fn states<T: Send + 'static>(&self, account: &Arc<str>, read: impl FnOnce(&History, &str, Vec<State>) -> Answer<T> + Send + 'static) -> Answer<T> {
        let (history, account) = (Arc::clone(&self.0.history), Arc::clone(account));
        aside(move || {
            let states = history.states(&account).map_err(fault)?;
            read(&history, &account, states)
        })
        .await
    }
}

fn unknown(tile: &TileName) -> Refusal {
    Refusal::missing("unknown_widget", format!("the workspace has reported no history of a widget \"{tile}\" (widgets/{tile}/)"))
}

fn unknown_commit(message: String) -> Refusal {
    Refusal::missing("unknown_commit", message)
}

/// Which of them is meant: by its whole name, or by at least seven characters with which only it begins.
fn named(ids: &[impl AsRef<str>], asked: &str) -> Option<usize> {
    let whole = ids.iter().position(|id| id.as_ref() == asked);
    let mut begin = ids.iter().enumerate().filter(|(_, id)| asked.len() >= 7 && id.as_ref().starts_with(asked)).map(|(at, _)| at);
    whole.or_else(|| begin.next().filter(|_| begin.next().is_none()))
}

/// The SHA-256 of a tile's two files, its description first.
fn files_of<'a>(state: &'a State, tile: &TileName) -> [Option<&'a String>; 2] {
    [TileFile::Manifest, TileFile::Page].map(|file| state.files.get(&Path::Tile(tile.clone(), file).to_string()))
}

fn versions<'a>(states: &'a [State], tile: &TileName) -> Vec<Version<'a>> {
    let mut versions = Vec::new();
    for (at, state) in states.iter().enumerate() {
        let files = files_of(state, tile);
        if files != states.get(at + 1).map(|before| files_of(before, tile)).unwrap_or_default() {
            versions.push(Version { state, is_gone: files == [None, None] });
        }
    }
    versions
}

/// What each version of a tile was, and how the tile is known when the last one removed it.
fn commits_of(history: &History, account: &str, states: &[State], tile: &TileName, language: Language) -> Answer<(Vec<TileCommit>, Option<Removed>)> {
    let versions = versions(states, tile);
    let mut commits = Vec::new();
    for Version { state, .. } in &versions {
        let [manifest, _] = files_of(state, tile);
        let manifest = manifest.map(|hash| history.text(account, hash)).transpose().map_err(fault)?.flatten();
        commits.push(TileCommit {
            sha: Sha(state.id.clone()),
            message: Cut(state.message.clone()),
            at: When(state.at.clone()),
            author: Cut(state.author.clone()),
            data_version: manifest.and_then(|text| described(&text)).map(|manifest| manifest.data_version),
        });
    }
    Ok((commits, removal(history, account, &versions, tile, language)?))
}

fn removal(history: &History, account: &str, versions: &[Version<'_>], tile: &TileName, language: Language) -> Answer<Option<Removed>> {
    let Some(removal) = versions.first().filter(|version| version.is_gone) else { return Ok(None) };
    let Some(last) = versions.iter().find(|version| !version.is_gone) else { return Ok(None) };
    let [manifest, _] = files_of(last.state, tile);
    let manifest = manifest.map(|hash| history.text(account, hash)).transpose().map_err(fault)?.flatten();
    let title = manifest.and_then(|text| described(&text)).map_or_else(|| tile.to_string(), |manifest| manifest.title_in(language).to_owned());
    Ok(Some(Removed { removed: Sha(removal.state.id.clone()), title: Cut(title) }))
}

/// The tiles that an earlier state had and the last one has not.
fn removed(history: &History, account: &str, states: &[State], language: Language) -> Answer<IndexMap<TileName, Removed>> {
    let tiles: BTreeSet<TileName> = states.iter().flat_map(|state| state.files.keys()).filter_map(|path| Path::read(path)?.tile().cloned()).collect();
    let removed = tiles.into_iter().filter_map(|tile| Some(removal(history, account, &versions(states, &tile), &tile, language).transpose()?.map(|removed| (tile, removed))));
    removed.collect()
}
