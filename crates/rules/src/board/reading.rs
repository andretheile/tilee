//! The reading of a `board.json`, and of an arrangement that the page sends.

use std::collections::HashMap;

use serde_json::{Map, Value};

use super::{Board, Entry, Folder, Page, Place, ROW_MAX, TILES_MAX, Tile, TileRef};
use crate::fields::{self, keep};
use crate::manifest::{COLUMNS, ROWS};
use crate::names::TileName;
use crate::problems::Problems;
use crate::said::Sentence;
use crate::say;
use crate::text::{first_units, trim, units};

const FILE: &str = "board.json";
const TITLE_MAX: usize = 120;
const FOLDER_TITLE_MAX: usize = 60;
const PLACE_FIELDS: [&str; 4] = ["x", "y", "w", "h"];

/// What is done about an entry or a field that is not right.
const NOT_SHOWN: &str = "; it is not shown";
const TILE_NOT_SHOWN: &str = "; the tile is not shown";
const FOLDER_NOT_SHOWN: &str = "; the folder is not shown";
const IGNORED: &str = "; it is ignored";

impl Board {
    /// The `board.json` of an account that has the tiles which `own` knows by their names; what is wrong is said, and what
    /// is right is on the board.
    pub fn read(text: &str, own: impl Fn(&str) -> bool, problems: &mut Problems) -> Self {
        let mut board = Self::default();
        let Some(value) = problems.json(FILE, text) else { return board };
        let Value::Object(object) = value else {
            problems.error(FILE, say!("problem.not_object"), "");
            return board;
        };
        problems.unknown_fields(FILE, "", &object, &["version", "title", "pinned", "page"]);
        problems.version(FILE, &object);
        match object.get("title").map(|title| title.as_str().map(trim).filter(|title| !title.is_empty())) {
            None => problems.warning(FILE, say!("problem.title_missing", title = &*board.title), ""),
            Some(None) => problems.error(FILE, say!("problem.title_empty"), ""),
            Some(Some(title)) => board.title = first_units(title, TITLE_MAX).to_owned(),
        }
        match object.get("pinned") {
            None => {}
            Some(Value::Array(list)) => board.pinned = Grid::Board.read(list, &own, problems).unwrap_or_default(),
            Some(_) => problems.error(FILE, Sentence::plain("pinned must be an array"), ""),
        }
        match object.get("page") {
            None | Some(Value::Null) => {}
            Some(page) => match page.get("pinned") {
                Some(Value::Array(list)) => {
                    page.as_object().into_iter().for_each(|page| problems.unknown_fields(FILE, "page", page, &["pinned"]));
                    board.page = Grid::Page.read(list, &own, problems).map(|entries| Page { pinned: tiles(entries) });
                }
                _ => problems.error(FILE, Sentence::plain("page must be { \"pinned\": [...] }; the page follows the board's order"), ""),
            },
        }
        board
    }
}

/// The arrangement of the board in what the page sends, `{ "pinned": [...] }`; or why it is none.
pub fn layout_from_page(body: &Value, own: impl Fn(&str) -> bool) -> Result<Vec<Entry>, String> {
    let list = only_list(body).ok_or("expected { \"pinned\": [{ \"widget\", \"x\", \"y\", \"w\", \"h\" }] } or { \"page\": { \"pinned\": [...] } }")?;
    if list.len() > TILES_MAX {
        return Err(format!("at most {TILES_MAX} tiles"));
    }
    if count(list) > TILES_MAX {
        return Err(format!("at most {TILES_MAX} tiles including the tiles of folders"));
    }
    all_right(Grid::Board, list, &own)
}

/// The same of the public page, `{ "page": { "pinned": [...] } }`; `{ "page": null }` takes its own order away.
pub fn order_from_page(body: &Value, own: impl Fn(&str) -> bool) -> Result<Option<Vec<Tile>>, String> {
    let page = body.as_object().filter(|body| body.len() == 1).and_then(|body| body.get("page")).ok_or("the body is { \"pinned\" } or { \"page\" }")?;
    if page.is_null() {
        return Ok(None);
    }
    let list = only_list(page).ok_or("page must be { \"pinned\": [{ \"widget\", \"x\", \"y\", \"w\", \"h\" }] } or null")?;
    if list.len() > TILES_MAX {
        return Err(format!("at most {TILES_MAX} tiles"));
    }
    all_right(Grid::Page, list, &own).map(|entries| Some(tiles(entries)))
}

/// The list of `{ "pinned": [...] }`, when it has nothing else.
fn only_list(value: &Value) -> Option<&[Value]> {
    let object = value.as_object().filter(|object| object.len() == 1)?;
    object.get("pinned")?.as_array().map(Vec::as_slice)
}

fn all_right(grid: Grid, list: &[Value], own: &dyn Fn(&str) -> bool) -> Result<Vec<Entry>, String> {
    let mut problems = Problems::default();
    let entries = grid.read(list, own, &mut problems).unwrap_or_default();
    problems.first().map_or(Ok(entries), |wrong| Err(wrong.to_owned()))
}

fn tiles(entries: Vec<Entry>) -> Vec<Tile> {
    entries.into_iter().filter_map(|entry| if let Entry::Tile(tile) = entry { Some(tile) } else { None }).collect()
}

/// How many tiles a list of a file has, right or not, and those in its folders among them.
pub(super) fn count(list: &[Value]) -> usize {
    let tiles = |entry: &Value| match entry.get("subTiles") {
        // A folder is no tile itself.
        Some(Value::Array(inside)) => inside.len() + usize::from(entry.get("folder").is_none()),
        _ => 1,
    };
    list.iter().map(tiles).sum()
}

/// Whose list of entries it is.
#[derive(Clone, Copy, PartialEq)]
enum Grid {
    Board,
    Folder,
    Page,
}

impl Grid {
    /// Reads the list of the board or the page. A list that has too many tiles, or one tile twice, is none: nobody could
    /// say which of the two is meant.
    fn read(self, list: &[Value], own: &dyn Fn(&str) -> bool, problems: &mut Problems) -> Option<Vec<Entry>> {
        let (name, whose, until) = match self {
            Self::Page => ("page.pinned", "page", "the page follows the board's order until"),
            Self::Board | Self::Folder => ("pinned", "board", "the board is not laid out until"),
        };
        // Counted before anything of it is looked at, so that a file costs no more than a board.
        let with_folders = count(list);
        let too_many = if list.len() > TILES_MAX {
            Some((list.len(), ""))
        } else {
            (self == Self::Board && with_folders > TILES_MAX).then_some((with_folders, " including the tiles of folders"))
        };
        if let Some((count, including)) = too_many {
            let why = format!(
                "{name} has {count} tiles{including} but a {whose} shows at most {TILES_MAX} widgets; {until} {name} has at most {TILES_MAX} tiles{including}, one per widget"
            );
            problems.error(FILE, Sentence::plain(why), "");
            return None;
        }
        let mut reading = Reading { own, problems, whose, until, named: HashMap::new(), keys: HashMap::new(), twice: false };
        let mut entries = reading.entries(list, name, self);
        entries.retain(|(part, entry)| {
            let Entry::Folder(folder) = entry else { return true };
            let right = !reading.named.contains_key(&*folder.key) || folder.has(&folder.key);
            if !right {
                let key = &folder.key;
                let why = format!("{part}.folder is \"{key}\", the name of a tile outside it, and a folder's key names a tile only when that tile is in it");
                reading.error(why, FOLDER_NOT_SHOWN);
            }
            right
        });
        (!reading.twice).then(|| entries.into_iter().map(|(_, entry)| entry).collect())
    }
}

/// An arrangement while it is read.
struct Reading<'a> {
    own: &'a dyn Fn(&str) -> bool,
    problems: &'a mut Problems,
    whose: &'static str,
    until: &'static str,
    /// Where each tile is named first, and each folder.
    named: HashMap<String, String>,
    keys: HashMap<TileName, String>,
    twice: bool,
}

impl Reading<'_> {
    fn error(&mut self, what: impl AsRef<str>, outcome: &str) {
        self.problems.error(FILE, Sentence::plain(format!("{}{outcome}", what.as_ref())), outcome);
    }

    fn ignored(&mut self, what: String) {
        self.problems.warning(FILE, Sentence::plain(format!("{what}{IGNORED}")), IGNORED);
    }

    /// The entries of one grid that are right, each with where it stands in the file.
    fn entries(&mut self, list: &[Value], name: &str, grid: Grid) -> Vec<(String, Entry)> {
        let mut entries: Vec<(String, Entry)> = Vec::new();
        for (at, value) in list.iter().enumerate() {
            let part = format!("{name}[{at}]");
            let entry = match (value.get("folder"), grid) {
                (None, _) => self.tile(value, &part, grid).map(Entry::Tile),
                (Some(_), Grid::Board) => self.folder(value, &part).map(Entry::Folder),
                (Some(_), Grid::Folder) => {
                    self.error(format!("{part} is a folder, and a folder holds tiles, never a folder"), NOT_SHOWN);
                    None
                }
                (Some(_), Grid::Page) => {
                    self.error(format!("{part} is a folder, and the page has none: it shows each tile on its own"), NOT_SHOWN);
                    None
                }
            };
            let Some(entry) = entry else { continue };
            let called = |entry: &Entry| match entry {
                Entry::Tile(tile) => tile.name.to_string(),
                Entry::Folder(folder) => folder.key.to_string(),
            };
            if let Entry::Tile(tile) = &entry
                && grid == Grid::Page
                && !tile.name.is_own()
            {
                self.problems.error(FILE, say!("problem.not_own_on_page", where = part, name = &*tile.name), ", so it is not shown there");
                continue;
            }
            if let Some((other, over)) = entries.iter().find(|(_, other)| other.place().overlaps(entry.place())) {
                let what = say!("problem.overlaps", where = part, name = called(&entry), other = other, otherName = called(over));
                self.problems.error(FILE, what, NOT_SHOWN);
                continue;
            }
            if let Entry::Tile(tile) = &entry
                && !self.is_first(&tile.name, &part)
            {
                continue;
            }
            entries.push((part, entry));
        }
        entries
    }

    /// Whether a tile is named here for the first time; the account has to have it, or somebody else.
    fn is_first(&mut self, tile: &TileRef, part: &str) -> bool {
        if let Some(first) = self.named.get(&**tile) {
            let why = format!("{part} is \"{tile}\" again (also {first}); a widget has one tile on the {}, so {} it is there once", self.whose, self.until);
            self.error(why, "");
            self.twice = true;
            return false;
        }
        self.named.insert(tile.to_string(), part.to_owned());
        // Whether somebody shares a tile is asked when the board is shown.
        if tile.is_own() && !(self.own)(tile) {
            self.problems.error(FILE, say!("problem.unknown_widget", where = part, name = &**tile), "");
        }
        true
    }

    fn tile(&mut self, value: &Value, part: &str, grid: Grid) -> Option<Tile> {
        let mut faults = Vec::new();
        let tile = Tile::read(value, part, &mut faults);
        faults.iter().for_each(|fault| self.error(fault, TILE_NOT_SHOWN));
        let (tile, object) = (tile?, value.as_object()?);
        let known: Vec<_> = ["widget"].into_iter().chain(PLACE_FIELDS).chain(if grid == Grid::Page { [].as_slice() } else { &["phone", "collapsed"] }.iter().copied()).collect();
        self.problems.unknown_fields(FILE, part, object, &known);
        if grid == Grid::Page {
            return Some(Tile::at(tile.name, tile.place));
        }
        self.phone(object, tile.phone, part);
        if tile.collapsed.is_none() && object.contains_key("collapsed") {
            self.ignored(format!("{part}.collapsed must be true or false, whether the user collapsed the tile or opened it"));
        }
        Some(tile)
    }

    fn phone(&mut self, object: &Map<String, Value>, read: Option<u32>, part: &str) {
        if read.is_none() && object.contains_key("phone") {
            self.ignored(format!("{part}.phone must be a whole number from 0 to {TILES_MAX}, the entry's place in the column on a phone"));
        }
    }

    fn folder(&mut self, value: &Value, part: &str) -> Option<Folder> {
        self.folder_or_why(value.as_object()?, part).map_err(|why| self.error(why, FOLDER_NOT_SHOWN)).ok()
    }

    /// A folder; or why it is not shown, the last thing to be said of it.
    fn folder_or_why(&mut self, object: &Map<String, Value>, part: &str) -> Result<Folder, String> {
        if object.contains_key("widget") {
            return Err(format!("{part} has both \"folder\" and \"widget\", and an entry is a tile or a folder"));
        }
        let key = object.get("folder").and_then(Value::as_str).and_then(|key| TileName::try_from(key).ok());
        let key = key.ok_or_else(|| format!("{part}.folder must be a folder's key (lowercase letters, digits and hyphens, at most 40 characters)"))?;
        let mut faults = Vec::new();
        let place = Place::read(object, part, &mut faults).ok_or_else(|| {
            let last = faults.pop().unwrap_or_default();
            faults.iter().for_each(|fault| self.error(fault, FOLDER_NOT_SHOWN));
            last
        })?;
        self.problems.unknown_fields(FILE, part, object, &["folder", "groupTitle", "cover", "x", "y", "w", "h", "phone", "subTiles"]);
        if let Some(first) = self.keys.get(&key) {
            return Err(format!("{part} is the folder \"{key}\" again (also {first}), and a key names one folder"));
        }
        let list = object.get("subTiles").and_then(Value::as_array).ok_or_else(|| format!("{part}.subTiles must be the list of the folder's tiles"))?;
        self.keys.insert(key.clone(), part.to_owned());
        let entries = self.entries(list, &format!("{part}.subTiles"), Grid::Folder);
        let folder = Folder::new(key, object, place, tiles(entries.into_iter().map(|(_, entry)| entry).collect()));
        let key = &folder.key;
        if folder.tiles.is_empty() {
            return Err(format!("{part} (\"{key}\") has no tile that is shown, and a folder holds at least one"));
        }
        self.phone(object, folder.phone, part);
        if folder.title.is_none() && object.contains_key("groupTitle") {
            self.ignored(format!("{part}.groupTitle must be a text of 1 to {FOLDER_TITLE_MAX} characters, the folder's name"));
        }
        if folder.cover.is_none() && object.contains_key("cover") {
            let outcome = "; it is ignored, and the page makes the folder's cover";
            self.problems.warning(FILE, Sentence::plain(format!("{part}.cover must name one of the folder's tiles{outcome}")), outcome);
        }
        if folder.title.is_none() && folder.cover.is_none() {
            let why = format!("{part} (\"{key}\") has neither \"groupTitle\" nor \"cover\"; its key stands in for its name");
            self.problems.warning(FILE, Sentence::plain(why), "");
        }
        Ok(folder)
    }
}

impl Tile {
    /// A tile whose name and place are right; what is not goes to the faults. A field that only says how it is shown is
    /// left out when it is not right.
    pub(super) fn read(value: &Value, part: &str, faults: &mut Vec<String>) -> Option<Self> {
        let object = keep(faults, part, Some(fields::object(Some(value))))?;
        let name = fields::text(object.get("widget"), "a widget name").and_then(|name| {
            let form = "must be a widget name (lowercase letters, digits and hyphens, at most 40 characters) or a shared widget such as \"@alex/shopping\"";
            TileRef::try_from(name).map_err(|_| form.into())
        });
        let name = keep(faults, &format!("{part}.widget"), Some(name));
        let place = Place::read(object, part, faults);
        Some(Self { name: name?, place: place?, phone: phone(object), collapsed: object.get("collapsed").and_then(Value::as_bool) })
    }
}

impl Folder {
    /// A folder of these tiles. Its title, its cover and its place on a phone are those in the file, as far as they are
    /// right.
    pub(super) fn new(key: TileName, object: &Map<String, Value>, place: Place, tiles: Vec<Tile>) -> Self {
        let text = |key: &str| object.get(key).and_then(Value::as_str);
        let title = text("groupTitle").map(trim).filter(|title| !title.is_empty() && units(title) <= FOLDER_TITLE_MAX).map(str::to_owned);
        let cover = text("cover").and_then(|cover| cover.try_into().ok());
        let mut folder = Self { key, title, cover, place, phone: phone(object), tiles };
        folder.drop_cover_outside();
        folder
    }

    /// The cover is one of the tiles in the folder.
    pub(super) fn drop_cover_outside(&mut self) {
        self.cover.take_if(|cover| !self.tiles.iter().any(|tile| tile.name == *cover));
    }
}

impl Place {
    pub(super) fn read(object: &Map<String, Value>, part: &str, faults: &mut Vec<String>) -> Option<Self> {
        let mut number = |key: &str, min, max| keep(faults, &format!("{part}.{key}"), Some(fields::whole(object.get(key), min, max)));
        let (x, y, w, h) = (number("x", 0, COLUMNS - 1), number("y", 0, ROW_MAX), number("w", 1, COLUMNS), number("h", 1, ROWS));
        let place = Self { x: x?, y: y?, w: w?, h: h? };
        if faults.is_empty() && place.x + place.w > COLUMNS {
            faults.push(format!("{part} x + w must be at most {COLUMNS}"));
        }
        faults.is_empty().then_some(place)
    }
}

/// Its place in one column. There are no more places than tiles.
fn phone(object: &Map<String, Value>) -> Option<u32> {
    fields::whole(object.get("phone"), 0, TILES_MAX as u32).ok()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::super::tests::{folder, tile, with};
    use super::*;

    const OWN: [&str; 4] = ["pace", "shoes", "sleep", "notes"];

    fn own(name: &str) -> bool {
        OWN.contains(&name)
    }

    fn read(file: &Value) -> (Board, Vec<String>) {
        let mut problems = Problems::default();
        let board = Board::read(&file.to_string(), own, &mut problems);
        (board, problems.list().into_iter().map(|problem| problem.message).collect())
    }

    /// The entries of a board that are shown, and what is said of the others.
    fn pinned(entries: &[Value]) -> (Value, Vec<String>) {
        let (board, said) = read(&json!({ "title": "Home", "pinned": entries }));
        (json!(board.pinned), said)
    }

    #[test]
    fn a_file_that_is_no_board_is_one_without_tiles() {
        for text in ["{", "[]", "5"] {
            let mut problems = Problems::default();
            assert_eq!(Board::read(text, own, &mut problems), Board::default());
            assert_eq!(problems.list().len(), 1);
        }
        let (board, said) = read(&json!({ "version": 2, "title": " ", "pinned": {}, "page": [], "now": [], "$schema": "" }));
        assert_eq!(json!(board), json!({ "version": 1, "title": "My board", "pinned": [] }));
        let every = [
            "now is not a known field and is ignored",
            "version must be 1, found 2",
            "title must be a non-empty string",
            "pinned must be an array",
            "page must be { \"pinned\": [...] }; the page follows the board's order",
        ];
        assert_eq!(said, every);
        assert_eq!(read(&json!({})).1, ["title is missing; showing \"My board\""]);
        assert_eq!(units(&read(&json!({ "title": "x".repeat(130) })).0.title), 120);
    }

    #[test]
    fn what_is_right_is_on_the_board_as_it_is_written() {
        let entries = json!([
            with(tile("pace", 0, 0), json!({ "phone": 200, "collapsed": false })),
            tile("@anna@tilee.example/list", 4, 0),
            with(folder("daily", 8, 0, &[with(tile("shoes", 0, 0), json!({ "phone": 0, "collapsed": true })), tile("sleep", 4, 0)]), json!({ "cover": "sleep", "phone": 1 })),
        ]);
        assert_eq!(pinned(entries.as_array().unwrap()), (entries, vec![]));
        // A folder may have the name of a tile that is in it.
        assert_eq!(pinned(&[folder("pace", 0, 0, &[tile("pace", 0, 0)])]).1, [""; 0]);
    }

    #[test]
    fn a_tile_that_is_not_right_is_not_shown() {
        let wrong = [
            (json!(5), vec!["pinned[0] must be an object"]),
            (json!({}), vec!["pinned[0].widget is required", "pinned[0].x is required", "pinned[0].y is required", "pinned[0].w is required", "pinned[0].h is required"]),
            (
                with(tile("Pace", 0, 0), json!({ "x": "0", "y": 1.5 })),
                vec![
                    "pinned[0].widget must be a widget name (lowercase letters, digits and hyphens, at most 40 characters) or a shared widget such as \"@alex/shopping\"",
                    "pinned[0].x must be a number",
                    "pinned[0].y must be an integer",
                ],
            ),
            (
                with(tile("pace", 12, 10_001), json!({ "w": 0, "h": 49 })),
                vec!["pinned[0].x must be at most 11", "pinned[0].y must be at most 10000", "pinned[0].w must be at least 1", "pinned[0].h must be at most 48"],
            ),
            (tile("pace", 9, 0), vec!["pinned[0] x + w must be at most 12"]),
        ];
        for (entry, why) in wrong {
            let why: Vec<_> = why.into_iter().map(|why| format!("{why}; the tile is not shown")).collect();
            assert_eq!(pinned(&[entry]), (json!([]), why));
        }
        let (shown, said) = pinned(&[tile("pace", 0, 0), tile("shoes", 3, 2), tile("gone", 8, 0)]);
        assert_eq!(shown, json!([tile("pace", 0, 0), tile("gone", 8, 0)]));
        assert_eq!(said, ["pinned[1] (\"shoes\") overlaps pinned[0] (\"pace\"); it is not shown", "pinned[2].widget: unknown widget \"gone\" (no widgets/gone/ directory)"]);
        let odd = with(tile("pace", 0, 0), json!({ "phone": 201, "collapsed": 1, "colour": "red" }));
        let every = [
            "pinned[0].colour is not a known field and is ignored",
            "pinned[0].phone must be a whole number from 0 to 200, the entry's place in the column on a phone; it is ignored",
            "pinned[0].collapsed must be true or false, whether the user collapsed the tile or opened it; it is ignored",
        ];
        assert_eq!(pinned(&[odd]), (json!([tile("pace", 0, 0)]), every.map(String::from).to_vec()));
    }

    #[test]
    fn a_folder_that_is_not_right_is_not_shown() {
        let ok = |more: Value| with(folder("f", 0, 0, &[tile("pace", 0, 0)]), more);
        let wrong = [
            (ok(json!({ "widget": "pace" })), "pinned[0] has both \"folder\" and \"widget\", and an entry is a tile or a folder"),
            (ok(json!({ "folder": "Bad Key" })), "pinned[0].folder must be a folder's key (lowercase letters, digits and hyphens, at most 40 characters)"),
            (ok(json!({ "subTiles": "pace" })), "pinned[0].subTiles must be the list of the folder's tiles"),
            (ok(json!({ "subTiles": [] })), "pinned[0] (\"f\") has no tile that is shown, and a folder holds at least one"),
            (ok(json!({ "x": 10 })), "pinned[0] x + w must be at most 12"),
        ];
        for (entry, why) in wrong {
            assert_eq!(pinned(&[entry]), (json!([]), vec![format!("{why}; the folder is not shown")]));
        }
        assert_eq!(
            pinned(&[ok(json!({ "x": -1, "h": 0 }))]).1,
            ["pinned[0].x must be at least 0; the folder is not shown", "pinned[0].h must be at least 1; the folder is not shown"]
        );
        let odd = [
            (json!({ "subTiles": [tile("pace", 0, 0), folder("g", 4, 0, &[])] }), "pinned[0].subTiles[1] is a folder, and a folder holds tiles, never a folder; it is not shown"),
            (json!({ "subTiles": [tile("pace", 0, 0), tile("shoes", 2, 0)] }), "pinned[0].subTiles[1] (\"shoes\") overlaps pinned[0].subTiles[0] (\"pace\"); it is not shown"),
            (json!({ "cover": "pace", "groupTitle": "x".repeat(61) }), "pinned[0].groupTitle must be a text of 1 to 60 characters, the folder's name; it is ignored"),
            (json!({ "cover": "sleep" }), "pinned[0].cover must name one of the folder's tiles; it is ignored, and the page makes the folder's cover"),
            (json!({ "phone": "1" }), "pinned[0].phone must be a whole number from 0 to 200, the entry's place in the column on a phone; it is ignored"),
        ];
        for (more, said) in odd {
            let (shown, every) = pinned(&[ok(more)]);
            assert_eq!((shown[0]["subTiles"].clone(), every), (json!([tile("pace", 0, 0)]), vec![said.to_owned()]));
        }
        let mut nameless = ok(json!({}));
        nameless.as_object_mut().unwrap().remove("groupTitle");
        assert_eq!(pinned(&[nameless]).1, ["pinned[0] (\"f\") has neither \"groupTitle\" nor \"cover\"; its key stands in for its name"]);
    }

    #[test]
    fn a_name_is_there_once() {
        let two = [folder("f", 0, 0, &[tile("pace", 0, 0)]), folder("f", 4, 0, &[tile("shoes", 0, 0)])];
        assert_eq!(pinned(&two).1, ["pinned[1] is the folder \"f\" again (also pinned[0]), and a key names one folder; the folder is not shown"]);
        let outside = [folder("notes", 0, 0, &[tile("pace", 0, 0)]), tile("notes", 4, 0)];
        let why = "pinned[0].folder is \"notes\", the name of a tile outside it, and a folder's key names a tile only when that tile is in it; the folder is not shown";
        assert_eq!(pinned(&outside), (json!([tile("notes", 4, 0)]), vec![why.into()]));
        let twice = [folder("f", 0, 0, &[tile("pace", 0, 0)]), tile("pace", 4, 0), tile("shoes", 8, 0)];
        let why = "pinned[1] is \"pace\" again (also pinned[0].subTiles[0]); a widget has one tile on the board, so the board is not laid out until it is there once";
        assert_eq!(pinned(&twice), (json!([]), vec![why.into()]));
    }

    #[test]
    fn a_page_has_the_accounts_own_tiles_and_no_folders() {
        let page = [folder("f", 0, 0, &[]), tile("@anna/list", 4, 0), tile("shoes", 8, 0), with(tile("pace", 0, 0), json!({ "phone": 1 }))];
        let (board, said) = read(&json!({ "title": "Home", "page": { "pinned": page, "note": 1 } }));
        assert_eq!(json!(board.page), json!({ "pinned": [tile("shoes", 8, 0), tile("pace", 0, 0)] }));
        let every = [
            "page.note is not a known field and is ignored",
            "page.pinned[0] is a folder, and the page has none: it shows each tile on its own; it is not shown",
            "page.pinned[1].widget: \"@anna/list\" is someone else's widget; a page shows only your own, so it is not shown there",
            "page.pinned[3].phone is not a known field and is ignored",
        ];
        assert_eq!(said, every);
        let (board, said) = read(&json!({ "title": "Home", "page": { "pinned": [tile("pace", 0, 0), tile("pace", 4, 0)] } }));
        assert_eq!((board.page, said.len()), (None, 1));
    }

    #[test]
    fn too_many_tiles_are_counted_before_one_is_looked_at() {
        let empty = |count: usize| vec![json!({}); count];
        assert_eq!(pinned(&empty(200)).1.len(), 41);
        let many = "pinned has 201 tiles but a board shows at most 200 widgets; the board is not laid out until pinned has at most 200 tiles, one per widget";
        assert_eq!(pinned(&empty(201)), (json!([]), vec![many.into()]));
        let inside = "pinned has 201 tiles including the tiles of folders but a board shows at most 200 widgets; the board is not laid out until pinned has at most 200 tiles including the tiles of folders, one per widget";
        assert_eq!(pinned(&[tile("pace", 0, 0), folder("f", 4, 0, &empty(200))]).1, [inside]);
        assert_eq!(layout_from_page(&json!({ "pinned": empty(201) }), own), Err("at most 200 tiles".into()));
        assert_eq!(layout_from_page(&json!({ "pinned": [folder("f", 4, 0, &empty(201))] }), own), Err("at most 200 tiles including the tiles of folders".into()));
        assert_eq!(order_from_page(&json!({ "page": { "pinned": empty(201) } }), own), Err("at most 200 tiles".into()));
    }

    #[test]
    fn what_the_page_sends_is_right_in_everything_or_refused() {
        let layout = [with(tile("pace", 0, 0), json!({ "collapsed": true })), folder("f", 4, 0, &[tile("shoes", 0, 0)])];
        assert_eq!(json!(layout_from_page(&json!({ "pinned": layout }), own).unwrap()), json!(layout));
        let order = json!([tile("pace", 0, 0)]);
        assert_eq!(json!(order_from_page(&json!({ "page": { "pinned": order } }), own).unwrap()), order);
        assert_eq!(order_from_page(&json!({ "page": null }), own), Ok(None));
        let refused = [
            (tile("pace", 9, 0), "pinned[0] x + w must be at most 12"),
            (tile("gone", 0, 0), "pinned[0].widget: unknown widget \"gone\" (no widgets/gone/ directory)"),
            (with(tile("pace", 0, 0), json!({ "colour": 1 })), "pinned[0].colour is not a known field"),
            (with(tile("pace", 0, 0), json!({ "collapsed": 1 })), "pinned[0].collapsed must be true or false, whether the user collapsed the tile or opened it"),
            (with(folder("f", 0, 0, &[tile("pace", 0, 0)]), json!({ "cover": "x" })), "pinned[0].cover must name one of the folder's tiles"),
        ];
        for (entry, why) in refused {
            assert_eq!(layout_from_page(&json!({ "pinned": [entry] }), own), Err(why.into()));
        }
        let shared = order_from_page(&json!({ "page": { "pinned": [tile("@anna/list", 0, 0)] } }), own);
        assert_eq!(shared, Err("page.pinned[0].widget: \"@anna/list\" is someone else's widget; a page shows only your own".into()));
        for body in [json!(null), json!([]), json!({}), json!({ "pinned": 5 }), json!({ "pinned": [], "title": "x" })] {
            assert!(layout_from_page(&body, own).unwrap_err().starts_with("expected { \"pinned\": "), "{body}");
            assert!(order_from_page(&body, own).unwrap_err().starts_with("the body is "), "{body}");
        }
        assert!(order_from_page(&json!({ "page": [] }), own).unwrap_err().starts_with("page must be "));
    }
}
