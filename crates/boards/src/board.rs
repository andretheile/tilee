//! A board as its files describe it.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use serde::Deserialize;
use tilee_disk::sha256;
use tilee_rules::manifest::Kind;
use tilee_rules::names::TileName;
use tilee_rules::snapshot::{Path, TileFile};

use crate::shelf::{Page, Weight};

/// A board as it was sent last, or as the folder of a hub without accounts has it. It never changes: a board that is
/// sent takes the place of the one before.
pub struct Board {
    /// The tiles that can be shown.
    pub tiles: BTreeMap<TileName, Tile>,
    /// The tiles that have a folder, whether they can be shown or not.
    folders: BTreeSet<TileName>,
    /// It counts toward what the boards in memory may take, for as long as somebody has it.
    _weight: Weight,
}

pub struct Tile {
    pub kind: Kind,
    /// The form of the contents that its page reads.
    pub data_version: i64,
    /// Another one whenever the page shows something else.
    pub revision: String,
    /// The host of the site that it shows in a frame.
    pub(crate) shows_host: Option<String>,
    page: Option<Arc<Page>>,
}

impl Tile {
    /// Its page (`index.html`), when it has one of its own.
    #[must_use]
    pub fn page(&self) -> Option<&str> {
        self.page.as_ref().map(|page| page.text())
    }
}

/// A file of a board: its text and the SHA-256 of that.
pub(crate) type File = Arc<Page>;

impl Board {
    /// The board that these files make. `folders` are the tiles that have a folder, also one without files.
    pub(crate) fn of(files: &BTreeMap<Path, File>, mut folders: BTreeSet<TileName>, weigh: impl FnOnce(usize) -> Weight) -> Self {
        folders.extend(files.keys().filter_map(|path| if let Path::Tile(tile, _) = path { Some(tile.clone()) } else { None }));
        let tiles = folders.iter().filter_map(|name| Some((name.clone(), Tile::of(files, name)?))).collect();
        // Its pages count by themselves, once for all boards that have them.
        let described = files.iter().filter(|(path, _)| !matches!(path, Path::Tile(_, TileFile::Page))).map(|(_, file)| file.text().len()).sum::<usize>();
        Self { tiles, folders, _weight: weigh(described) }
    }

    /// Whether the tile has a folder on the board. What it holds is kept for as long as that is so.
    #[must_use]
    pub fn has(&self, tile: &str) -> bool {
        self.folders.contains(tile)
    }
}

/// What of a `widget.json` is needed here.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Described {
    #[serde(default)]
    kind: Kind,
    #[serde(default = "first")]
    data_version: i64,
    embed: Option<Embed>,
    site: Option<String>,
}

#[derive(Deserialize)]
struct Embed {
    url: String,
}

fn first() -> i64 {
    1
}

impl Tile {
    fn of(files: &BTreeMap<Path, File>, name: &TileName) -> Option<Self> {
        let file = |file| files.get(&Path::Tile(name.clone(), file));
        let described: Described = serde_json::from_str(file(TileFile::Manifest)?.text()).ok()?;
        let tile = |shows: &str| Self { kind: described.kind, data_version: described.data_version, revision: revision(&sha256(shows.as_bytes())), shows_host: None, page: None };
        Some(match described.kind {
            Kind::Widget => {
                let page = file(TileFile::Page)?;
                Self { revision: revision(page.sha256()), page: Some(Arc::clone(page)), ..tile("") }
            }
            Kind::Embed => {
                let url = described.embed.as_ref()?.url.as_str();
                Self { shows_host: host(url), ..tile(&format!("embed\n{url}")) }
            }
            Kind::Site => tile(&format!("site\n{}", described.site.as_ref()?)),
            Kind::Memory => tile("memory"),
            Kind::Script => tile("script"),
        })
    }
}

fn revision(sha256: &str) -> String {
    sha256[..12].to_owned()
}

fn host(url: &str) -> Option<String> {
    let url = url::Url::parse(url).ok()?;
    let host = url.host_str()?;
    Some(url.port().map_or_else(|| host.to_owned(), |port| format!("{host}:{port}")))
}
