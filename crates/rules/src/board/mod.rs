//! What is on a board: tiles, and folders of tiles, on a grid of twelve columns.
//!
//! [`Board`] is what a board.json says, for everybody who shows it or asks about it. Whoever changes the file does that
//! through [`Document`], which keeps what this Tilee does not know. What the page sends is read by [`layout_from_page`]
//! and [`order_from_page`], and is right in everything or refused.

mod document;
mod reading;

use std::collections::BTreeMap;

use schemars::JsonSchema;
use serde::Serialize;

use crate::addresses;
use crate::checked::{Not, checked_text};
use crate::fields::Version;
use crate::json::OrNull;
use crate::manifest::{COLUMNS, Size};
use crate::names::{TileName, check_tile};
use crate::snapshot::TILES_MAX;

pub use document::{Document, Merged, NoBoard};
pub use reading::{layout_from_page, order_from_page};

/// The last row in which an entry begins.
const ROW_MAX: u32 = 10_000;

checked_text! {
    /// What names a tile on a board: `shopping` for one of the account's own, `@anna/shopping` for one that somebody
    /// shares.
    TileRef, check_ref, Not
}

fn check_ref(text: &str) -> Result<(), Not> {
    if check_tile(text).is_ok() || addresses::Tile::is_written(text) { Ok(()) } else { Err(Not("the name of a tile or the address of a shared one")) }
}

impl TileRef {
    /// Whether it is one of the account's own.
    pub fn is_own(&self) -> bool {
        !self.starts_with('@')
    }
}

/// A `board.json`, in which everything is right. As JSON it is what the page gets of it.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(rename = "BoardLayout")]
pub struct Board {
    version: Version,
    pub title: String,
    pub pinned: Vec<Entry>,
    /// The order of the owner's public page, when it has one of its own.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page: Option<Page>,
}

// It is read by `layout_from_page` and `order_from_page`, and is there for the page's types.
/// What the page sends to arrange the board, or its person's public page.
#[derive(JsonSchema)]
#[serde(untagged)]
#[schemars(rename = "NewLayout")]
pub enum Arrangement {
    Board {
        pinned: Vec<Entry>,
    },
    Page {
        /// Null has it follow the board again.
        #[schemars(with = "OrNull<Page>")]
        page: Option<Page>,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(inline)]
pub struct Page {
    /// Tiles of the account, which are never collapsed here and have no place on a phone.
    pub pinned: Vec<Tile>,
}

#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[serde(untagged)]
#[schemars(rename = "PinnedEntry")]
pub enum Entry {
    Tile(Tile),
    Folder(Folder),
}

/// A tile on a board, and its place there.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(rename = "PinnedTile")]
pub struct Tile {
    #[serde(rename = "widget")]
    pub name: TileRef,
    #[serde(flatten)]
    pub place: Place,
    /// Its place in the one column of a narrow screen, when the person gave it one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub phone: Option<u32>,
    /// Whether the person collapsed it or opened it; without this, a tile is collapsed while it says that it is empty.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub collapsed: Option<bool>,
}

/// A set of tiles that is one cover on the board.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "PinnedFolder")]
pub struct Folder {
    /// What names it in an address and in its chat, for all its life. It is the name of a tile only when that is in it.
    #[serde(rename = "folder")]
    pub key: TileName,
    #[serde(rename = "groupTitle", skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    /// The tile in it whose cover is the folder's.
    #[serde(skip_serializing_if = "Option::is_none")]
    cover: Option<TileRef>,
    #[serde(flatten)]
    pub place: Place,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub phone: Option<u32>,
    /// At least one, on a grid of their own.
    #[serde(rename = "subTiles")]
    pub tiles: Vec<Tile>,
}

/// Where something is on a grid, and how large it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
pub struct Place {
    pub x: u32,
    pub y: u32,
    pub w: u32,
    pub h: u32,
}

impl Default for Board {
    /// The board of an account whose file cannot be read. The page shows its title in the person's language.
    fn default() -> Self {
        Self { version: Version, title: "My board".into(), pinned: Vec::new(), page: None }
    }
}

impl Board {
    /// Every tile on it, those in its folders among them.
    pub fn tiles(&self) -> impl Iterator<Item = &Tile> {
        self.pinned.iter().flat_map(Entry::tiles)
    }

    pub fn has(&self, tile: &str) -> bool {
        self.tiles().any(|on_it| *on_it.name == *tile)
    }

    pub fn folder(&self, key: &str) -> Option<&Folder> {
        self.folders().find(|folder| *folder.key == *key)
    }

    /// The folder that a tile is in.
    pub fn folder_of(&self, tile: &str) -> Option<&Folder> {
        self.folders().find(|folder| folder.has(tile))
    }

    /// Its entries as they stand in one column: in the person's own order, and those without a place in it after that, as
    /// the grid has them.
    pub fn in_one_column(&self) -> Vec<&Entry> {
        let mut entries: Vec<_> = self.pinned.iter().collect();
        entries.sort_by_key(|entry| (entry.phone().is_none(), entry.phone(), entry.place().row_by_row()));
        entries
    }

    /// Where the owner's public page has its tiles, for a visitor who may see those of `shown`, each with its size: in the
    /// page's own order or the board's, each as far up as it goes, and below them the tiles that are in neither.
    pub fn on_page(&self, shown: &BTreeMap<TileName, Size>) -> Vec<Tile> {
        // Row by row. The tiles of a folder stay together, also when a wide one stands further left than its folder.
        let mut order: Vec<(Place, Vec<(&TileRef, Place)>)> = match &self.page {
            Some(page) => page.pinned.iter().map(|tile| (tile.place, vec![(&tile.name, tile.place)])).collect(),
            None => self.pinned.iter().map(|entry| (entry.place(), entry.on_page())).collect(),
        };
        order.sort_by_key(|(place, _)| place.row_by_row());
        let mut columns = Columns::default();
        let seen = order.into_iter().flat_map(|(_, tiles)| tiles).filter(|(name, _)| shown.contains_key(&***name));
        let mut tiles: Vec<_> = seen.map(|(name, place)| Tile::at(name.clone(), columns.put(place.x, place.w, place.h))).collect();
        let rest: Vec<_> = shown.iter().filter(|(name, _)| !tiles.iter().any(|tile| *tile.name == ***name)).collect();
        for (name, size) in rest {
            tiles.push(Tile::at(name.into(), columns.put_highest(size.w, size.h)));
        }
        tiles
    }

    fn folders(&self) -> impl Iterator<Item = &Folder> {
        self.pinned.iter().filter_map(|entry| if let Entry::Folder(folder) = entry { Some(folder) } else { None })
    }
}

impl Entry {
    /// What names it among the entries of a board: `shopping`, or `folder:daily`.
    pub fn key(&self) -> String {
        match self {
            Self::Tile(tile) => tile.name.to_string(),
            Self::Folder(folder) => format!("folder:{}", folder.key),
        }
    }

    pub fn place(&self) -> Place {
        match self {
            Self::Tile(tile) => tile.place,
            Self::Folder(folder) => folder.place,
        }
    }

    /// The tile that it is, or those that are in it.
    pub fn tiles(&self) -> &[Tile] {
        match self {
            Self::Tile(tile) => std::slice::from_ref(tile),
            Self::Folder(folder) => &folder.tiles,
        }
    }

    fn phone(&self) -> Option<u32> {
        match self {
            Self::Tile(tile) => tile.phone,
            Self::Folder(folder) => folder.phone,
        }
    }

    /// Its tiles as the page has them, which knows no folders: each with its own size where the folder is, or left of it
    /// when it is too wide.
    fn on_page(&self) -> Vec<(&TileRef, Place)> {
        let Place { x, y, .. } = self.place();
        match self {
            Self::Tile(tile) => vec![(&tile.name, tile.place)],
            Self::Folder(folder) => folder.in_order().into_iter().map(|tile| (&tile.name, Place { x: x.min(COLUMNS.saturating_sub(tile.place.w)), y, ..tile.place })).collect(),
        }
    }
}

impl Tile {
    fn at(name: TileRef, place: Place) -> Self {
        Self { name, place, phone: None, collapsed: None }
    }
}

impl From<&TileName> for TileRef {
    fn from(name: &TileName) -> Self {
        Self(name.to_string())
    }
}

impl Folder {
    /// What it is called: its own title, or that of its cover tile, or its key.
    pub fn title<'a>(&'a self, title_of: impl FnOnce(&TileRef) -> Option<&'a str>) -> &'a str {
        self.title.as_deref().or_else(|| self.cover.as_ref().and_then(title_of).filter(|title| !title.is_empty())).unwrap_or(&self.key)
    }

    /// Its tiles as a person reads them: the cover tile, and then the others as its grid has them.
    pub fn in_order(&self) -> Vec<&Tile> {
        let mut tiles: Vec<_> = self.tiles.iter().collect();
        tiles.sort_by_key(|tile| (self.cover.as_ref() != Some(&tile.name), tile.place.row_by_row()));
        tiles
    }

    fn has(&self, tile: &str) -> bool {
        self.tiles.iter().any(|in_it| *in_it.name == *tile)
    }
}

impl Place {
    /// What sorts places from the top, and in a row from the left.
    fn row_by_row(self) -> (u32, u32) {
        (self.y, self.x)
    }

    fn overlaps(self, other: Self) -> bool {
        self.x < other.x + other.w && other.x < self.x + self.w && self.y < other.y + other.h && other.y < self.y + self.h
    }
}

/// How far down each column of a grid is filled.
#[derive(Default)]
struct Columns([u32; COLUMNS as usize]);

impl Columns {
    /// Puts something on top of what is in its columns.
    fn put(&mut self, x: u32, w: u32, h: u32) -> Place {
        let place = Place { x, y: self.top(x, w), w, h };
        self.0.iter_mut().skip(x as usize).take(w as usize).for_each(|filled| *filled = place.y + h);
        place
    }

    /// Puts something where it is highest, and there as far left as it goes.
    fn put_highest(&mut self, w: u32, h: u32) -> Place {
        let x = (0..=COLUMNS.saturating_sub(w)).min_by_key(|x| self.top(*x, w)).unwrap_or_default();
        self.put(x, w, h)
    }

    fn top(&self, x: u32, w: u32) -> u32 {
        self.0.iter().skip(x as usize).take(w as usize).copied().max().unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;
    use crate::problems::Problems;

    pub(super) fn tile(name: &str, x: u32, y: u32) -> Value {
        json!({ "widget": name, "x": x, "y": y, "w": 4, "h": 3 })
    }

    pub(super) fn folder(key: &str, x: u32, y: u32, tiles: &[Value]) -> Value {
        json!({ "folder": key, "groupTitle": "Daily", "x": x, "y": y, "w": 4, "h": 3, "subTiles": tiles })
    }

    /// A value with other fields.
    pub(super) fn with(mut value: Value, more: Value) -> Value {
        value.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        value
    }

    fn board(pinned: &[Value], page: Option<&[Value]>) -> Board {
        let mut problems = Problems::default();
        let page = page.map_or(Value::Null, |pinned| json!({ "pinned": pinned }));
        let board = Board::read(&json!({ "title": "Home", "pinned": pinned, "page": page }).to_string(), |_| true, &mut problems);
        assert_eq!(problems.list(), []);
        board
    }

    fn names<'a>(tiles: impl IntoIterator<Item = &'a Tile>) -> Vec<&'a str> {
        tiles.into_iter().map(|tile| &*tile.name).collect()
    }

    #[test]
    fn a_board_knows_its_tiles_and_folders() {
        let board = board(&[tile("notes", 0, 0), folder("daily", 4, 0, &[tile("todo", 4, 0), tile("@anna/list", 0, 0)])], None);
        assert_eq!(names(board.tiles()), ["notes", "todo", "@anna/list"]);
        assert!(board.has("todo") && board.has("@anna/list") && !board.has("daily"));
        assert_eq!(board.folder_of("todo"), board.folder("daily"));
        assert_eq!((board.folder_of("notes"), board.folder("todo")), (None, None));
        assert_eq!(board.pinned.iter().map(Entry::key).collect::<Vec<_>>(), ["notes", "folder:daily"]);
    }

    #[test]
    fn a_folder_has_its_cover_first_and_its_name() {
        let inside = [tile("c", 4, 3), tile("a", 0, 0), tile("cover", 4, 0), tile("b", 0, 3)];
        let titled = |more: Value| match &board(&[with(folder("daily", 0, 0, &inside), more)], None).pinned[0] {
            Entry::Folder(folder) => folder.clone(),
            Entry::Tile(_) => unreachable!(),
        };
        let folder = titled(json!({ "cover": "cover" }));
        assert_eq!(names(folder.in_order()), ["cover", "a", "b", "c"]);
        assert_eq!(folder.title(|_| Some("The cover's")), "Daily");
        let mut unnamed = folder;
        unnamed.title = None;
        assert_eq!(
            [unnamed.title(|cover| (&**cover == "cover").then_some("The cover's")), unnamed.title(|_| Some("")), unnamed.title(|_| None)],
            ["The cover's", "daily", "daily"]
        );
    }

    #[test]
    fn one_column_has_the_persons_order_and_then_that_of_the_grid() {
        let numbered = |name: &str, x, y, phone: u32| with(tile(name, x, y), json!({ "phone": phone }));
        let entries = [tile("late", 0, 9), numbered("second", 0, 0, 7), tile("early", 8, 3), numbered("also-second", 4, 0, 7), numbered("first", 0, 6, 0)];
        let order: Vec<_> = board(&entries, None).in_one_column().iter().map(|entry| entry.key()).collect();
        assert_eq!(order, ["first", "second", "also-second", "early", "late"]);
    }

    #[test]
    fn a_page_shows_what_its_visitor_may_see_without_gaps() {
        let shown = |names: &[&str]| names.iter().map(|name| (TileName::try_from(*name).unwrap(), Size { w: 4, h: 3 })).collect();
        let entries =
            [tile("b", 8, 0), tile("a", 0, 0), tile("@anna/list", 4, 0), folder("daily", 8, 3, &[with(tile("wide", 0, 3), json!({ "w": 6 })), tile("d", 4, 0)]), tile("c", 0, 6)];
        let page = board(&entries, None).on_page(&shown(&["a", "b", "c", "d", "wide", "new"]));
        let at: Vec<_> = page.iter().map(|tile| (&*tile.name, tile.place.x, tile.place.y, tile.place.w)).collect();
        // The folder's tiles stand where it is, the wide one further left; what is nowhere on the board comes last.
        assert_eq!(at, [("a", 0, 0, 4), ("b", 8, 0, 4), ("d", 8, 3, 4), ("wide", 6, 6, 6), ("c", 0, 3, 4), ("new", 0, 6, 4)]);
        let own = board(&entries, Some(&[tile("c", 0, 5), tile("a", 4, 0)])).on_page(&shown(&["a", "c", "d"]));
        assert_eq!(json!(own), json!([tile("a", 4, 0), tile("c", 0, 0), tile("d", 8, 0)]));
    }

    #[test]
    fn a_tile_is_named_by_its_name_or_by_its_address() {
        for (name, own) in [("shopping", true), ("@anna/shopping", false), ("@anna@tilee.example/shopping", false)] {
            assert_eq!(TileRef::try_from(name).unwrap().is_own(), own);
        }
        for name in ["", "Shopping", "anna/shopping", "@anna", "@Anna/shopping", "folder:daily"] {
            assert!(TileRef::try_from(name).is_err(), "{name}");
        }
    }
}
