//! What a run reads of a board before it puts it in order: each entry with what the hub knows of it, and never what a tile
//! holds. Of somebody else's tile it is only what the person sees of it in Today, its title and its owner.

use std::collections::BTreeSet;
use std::sync::Arc;

use serde::Serialize;
use tilee_boards::{Board, View};
use tilee_kit::{Answer, Time};
use tilee_rules::board::{self, TileRef};
use tilee_rules::text::{cut, trim};
use tilee_workbench::Stand;

use crate::Day;
use crate::lines::Shown as Line;
use crate::placed::Placed;
use crate::tiles_on;
use crate::viewer::Viewer;
use crate::who::Actor;

const DESCRIPTION: usize = 160;

/// A tile or a folder on the board. What is said of a folder is said of the tiles in it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Entry {
    pub key: String,
    title: String,
    /// How its own manifest begins to describe it.
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    size: Size,
    /// The name of whoever shares it.
    #[serde(skip_serializing_if = "Option::is_none")]
    owner: Option<String>,
    /// The titles of a folder's tiles.
    #[serde(skip_serializing_if = "Option::is_none")]
    tiles: Option<Vec<String>>,
    /// Whether it holds anything. Not known of somebody else's tile, like all that follows.
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    refresh: Option<Refreshed>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    setup_waits: bool,
    /// Whether it waits for the person, so that it stands before all that does not.
    pub waits: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    today: Option<InToday>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    lines: Vec<Said>,
    /// The person's own choice.
    #[serde(skip_serializing_if = "Option::is_none")]
    collapsed: Option<bool>,
}

/// How a script did last; both are null while it has not run.
#[derive(Serialize)]
struct Refreshed {
    ok: Option<bool>,
    at: Option<Time>,
}

#[derive(Serialize)]
struct Size {
    w: u32,
    h: u32,
}

/// The tile was brought into Today.
#[derive(Serialize)]
struct InToday {
    reason: String,
    until: Time,
    by: Actor,
}

/// A line in Today.
#[derive(Serialize)]
struct Said {
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    from: Option<Time>,
    until: Time,
    #[serde(skip_serializing_if = "Option::is_none")]
    owner: Option<String>,
}

/// The entries of a person's board, in the order in which they have them in one column.
pub(super) async fn entries(day: &Day, account: &Arc<str>) -> Answer<(Vec<Entry>, Viewer)> {
    let board = day.0.boards.board(account, View::Draft).await?;
    let viewer = day.viewer(account, tiles_on(&board)).await?;
    let mut lines = Vec::new();
    for line in day.lines(&viewer).await? {
        let owner = viewer.owner(&line.widget);
        lines.extend(line.for_reader(owner).filter(|line| !line.hidden));
    }
    let stands = day.0.workbench.stands(account, &board).await?;
    let look = day.0.kit.look(account, move |own| {
        let holding: BTreeSet<_> = own.tiles_with_data()?.into_iter().collect();
        Ok((holding, Placed::of(&own.today()?, own.now())))
    });
    let (holding, placed) = look.await?;

    let title = |tile: &TileRef| viewer.title(&board, tile).unwrap_or(tile).to_owned();
    let entry = |entry: &board::Entry| {
        let tiles: Vec<&TileRef> = match entry {
            board::Entry::Tile(tile) => vec![&tile.name],
            board::Entry::Folder(folder) => folder.in_order().into_iter().map(|tile| &tile.name).collect(),
        };
        let own: Vec<_> = tiles.iter().filter(|tile| tile.is_own()).collect();
        let stands: Vec<&Stand> = own.iter().filter_map(|tile| stands.get(&****tile)).collect();
        // One that failed says more than one that went well after it.
        let refresh = stands.iter().filter_map(|stand| stand.refresh).max_by_key(|refresh| (refresh.ok == Some(false), refresh.at));
        let setup_waits = stands.iter().any(|stand| stand.setup_waits);
        let place = entry.place();
        let mut shown = Entry {
            key: entry.key(),
            title: String::new(),
            description: None,
            size: Size { w: place.w, h: place.h },
            owner: None,
            tiles: None,
            data: (!own.is_empty()).then(|| own.iter().any(|tile| holding.contains(&****tile))),
            waits: setup_waits || refresh.is_some_and(|refresh| refresh.ok == Some(false)),
            refresh: refresh.map(|refresh| Refreshed { ok: refresh.ok, at: refresh.at }),
            setup_waits,
            today: placed.entries.iter().find(|entry| tiles.contains(&&entry.widget)).map(|entry| InToday { reason: entry.reason.clone(), until: entry.until, by: entry.by }),
            lines: lines.iter().filter(|line| tiles.contains(&&line.widget)).map(Said::of).collect(),
            collapsed: None,
        };
        match entry {
            board::Entry::Tile(tile) => {
                shown.title = title(&tile.name);
                shown.description = describes(&board, &tile.name);
                shown.owner = viewer.owner(&tile.name).map(str::to_owned);
                shown.collapsed = tile.collapsed;
            }
            board::Entry::Folder(folder) => {
                shown.title = folder.title(|cover| viewer.title(&board, cover)).to_owned();
                shown.tiles = Some(tiles.into_iter().map(title).collect());
            }
        }
        shown
    };
    let entries = board.layout.in_one_column().into_iter().map(entry).collect();
    Ok((entries, viewer))
}

fn describes(board: &Board, tile: &str) -> Option<String> {
    let description = trim(board.tiles.get(tile)?.manifest.description.as_deref()?);
    (!description.is_empty()).then(|| cut(description, DESCRIPTION).into_owned())
}

impl Said {
    fn of(Line { line, owner, .. }: &Line) -> Self {
        Self { text: line.text.clone(), from: line.from, until: line.until, owner: owner.clone() }
    }
}
