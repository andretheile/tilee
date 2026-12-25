//! Changes to a `board.json`.

use std::collections::HashSet;

use serde::Serialize;
use serde_json::{Map, Value};

use super::reading::count;
use super::{Entry, Folder, Place, ROW_MAX, TILES_MAX, Tile, TileRef};
use crate::json;
use crate::manifest::{COLUMNS, Size};
use crate::names::TileName;
use crate::text::first_units;

/// A `board.json` that is to be changed. Everything in it that the change does not touch stays as it is, whether this
/// Tilee knows it or not.
#[derive(Debug)]
pub struct Document {
    fields: Map<String, Value>,
    text: Option<String>,
}

/// Why a file is not changed: what the person wrote there would be lost.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum NoBoard {
    /// With the first words of what is wrong.
    #[error("board.json is not JSON: {0}")]
    NotJson(String),
    #[error("board.json is not a JSON object")]
    NotObject,
}

/// What became of the tiles that the page and the file do not both have, by their names.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Merged {
    /// On the board, though the page does not name them: it cannot have shown them yet.
    pub kept: Vec<String>,
    /// Not on the board, though the page names them: the account has them no more.
    pub dropped: Vec<String>,
}

impl Document {
    /// The document of a file's text; without a file, the one of a new board.
    pub fn read(text: Option<&str>) -> Result<Self, NoBoard> {
        let value = text.map_or_else(|| Ok(serde_json::json!({ "version": 1 })), json::parse);
        match value.map_err(|error| NoBoard::NotJson(first_units(&error.to_string(), 120).to_owned()))? {
            Value::Object(fields) => Ok(Self { fields, text: text.map(str::to_owned) }),
            _ => Err(NoBoard::NotObject),
        }
    }

    /// The text to write, or none when the file says the same already, perhaps in another form.
    pub fn into_text(self) -> Option<String> {
        json::file_text(&Value::Object(self.fields), self.text.as_deref())
    }

    /// Puts the page's arrangement on the board. A tile that is on the board in the file and that the page cannot have
    /// shown (`unseen`) stays, moved down where the page has something else; one that the account does not have any more
    /// (`exists`) goes.
    pub fn put_layout(&mut self, mut layout: Vec<Entry>, exists: impl Fn(&str) -> bool, unseen: impl Fn(&str) -> bool) -> Merged {
        let mut merge = Merge { named: layout.iter().flat_map(Entry::tiles).map(|tile| tile.name.to_string()).collect(), unseen: &unseen, kept: Vec::new() };
        let dropped = drop_missing(&mut layout, exists);
        let mut lines: Vec<_> = layout.into_iter().map(Line::Entry).collect();
        // A file with too many tiles is not laid out, so nobody has put one of them where they want it.
        for value in self.tiles_in("pinned").filter(|list| count(list) <= TILES_MAX).into_iter().flatten() {
            merge.add(value, &mut lines);
        }
        self.fields.insert("pinned".into(), json_of(&lines));
        Merged { kept: merge.kept, dropped }
    }

    /// Gives the owner's public page an order of its own, or takes it away; returns the names of the tiles that the
    /// account does not have any more.
    pub fn put_page(&mut self, order: Option<Vec<Tile>>, exists: impl Fn(&str) -> bool) -> Vec<String> {
        let mut page = match self.fields.get_mut("page") {
            Some(Value::Object(page)) => std::mem::take(page),
            _ => Map::new(),
        };
        page.shift_remove("pinned");
        let mut dropped = Vec::new();
        if let Some(order) = order {
            let mut entries = order.into_iter().map(Entry::Tile).collect();
            dropped = drop_missing(&mut entries, exists);
            page.insert("pinned".into(), json_of(&entries));
        }
        if page.is_empty() {
            self.fields.shift_remove("page");
        } else {
            self.fields.insert("page".into(), page.into());
        }
        dropped
    }

    /// Puts a tile in the first free place, row by row from the top. Returns whether it is on the board now, where it may
    /// have been before; a board that has as many tiles as it may, or that cannot be read, takes none.
    pub fn add(&mut self, tile: &TileName, size: Size) -> bool {
        let list = match self.fields.entry("pinned").or_insert_with(|| Value::Array(Vec::new())) {
            Value::Array(list) if count(list) <= TILES_MAX => list,
            _ => return false,
        };
        if list.iter().any(|entry| names(entry, tile) || inside(entry).iter().any(|entry| names(entry, tile))) {
            return true;
        }
        let taken: Vec<_> = list.iter().filter_map(place_of).collect();
        // What is as far up as it can be is at the top or right below something.
        let mut rows: Vec<_> = taken.iter().map(|place| place.y + place.h).chain([0]).filter(|y| *y <= ROW_MAX).collect();
        rows.sort_unstable();
        // Narrower than two columns, a tile could not be taken hold of.
        let (w, h) = (size.w.clamp(2, COLUMNS), size.h);
        let mut places = rows.into_iter().flat_map(|y| (0..=COLUMNS - w).map(move |x| Place { x, y, w, h }));
        let free = places.find(|place| !taken.iter().any(|other| other.overlaps(*place)));
        let Some(place) = free.filter(|_| count(list) < TILES_MAX) else { return false };
        list.push(json_of(&Tile::at(tile.into(), place)));
        true
    }

    /// Whether it has as many tiles as a board may have.
    pub fn is_full(&self) -> bool {
        self.tiles_in("pinned").is_some_and(|list| count(list) >= TILES_MAX)
    }

    /// Takes a tile off the board and off the page. A folder without a tile goes with its last one.
    pub fn remove(&mut self, tile: &TileName) {
        if self.tiles_in("pinned").is_some_and(|list| count(list) > TILES_MAX) {
            return;
        }
        let page = self.fields.get_mut("page").and_then(|page| page.get_mut("pinned")).and_then(Value::as_array_mut);
        page.into_iter().for_each(|list| list.retain(|entry| !names(entry, tile)));
        let Some(Value::Array(list)) = self.fields.get_mut("pinned") else { return };
        list.retain_mut(|entry| {
            let Some(object) = entry.as_object_mut().filter(|entry| entry.contains_key("folder")) else { return !names(entry, tile) };
            let Some(Value::Array(inside)) = object.get_mut("subTiles") else { return true };
            let before = inside.len();
            inside.retain(|entry| !names(entry, tile));
            let (went, empty) = (inside.len() < before, inside.is_empty());
            if went && object.get("cover").is_some_and(|cover| *cover == **tile) {
                object.shift_remove("cover");
            }
            !(went && empty)
        });
    }

    fn tiles_in(&self, field: &str) -> Option<&Vec<Value>> {
        self.fields.get(field)?.as_array()
    }
}

/// An entry of the new list.
#[derive(Serialize)]
#[serde(untagged)]
enum Line {
    Entry(Entry),
    /// What somebody wrote into the file that is no entry yet. It is said to them, and stays.
    AsWritten(Value),
}

/// The tiles of the file that come to those of the page.
struct Merge<'a> {
    /// The tiles that have their place.
    named: HashSet<String>,
    unseen: &'a dyn Fn(&str) -> bool,
    kept: Vec<String>,
}

impl Merge<'_> {
    /// Adds what the page cannot have shown of an entry of the file.
    fn add(&mut self, value: &Value, lines: &mut Vec<Line>) {
        let Some(key) = value.get("folder") else {
            if !self.keeps(value) {
                return;
            }
            lines.push(match Tile::read(value, "", &mut Vec::new()) {
                Some(tile) => Line::Entry(Entry::Tile(Tile { place: free_below(tile.place, places(lines)), ..tile })),
                None => Line::AsWritten(value.clone()),
            });
            return;
        };
        let (Some(object), Some(key)) = (value.as_object(), key.as_str().and_then(|key| TileName::try_from(key).ok())) else { return };
        let on_board = lines.iter_mut().find_map(|line| match line {
            Line::Entry(Entry::Folder(folder)) if folder.key == key => Some(folder),
            _ => None,
        });
        if let Some(folder) = on_board {
            self.fill(&mut folder.tiles, value);
        } else if let Some(place) = place_of(value) {
            let mut tiles = Vec::new();
            self.fill(&mut tiles, value);
            if !tiles.is_empty() {
                lines.push(Line::Entry(Entry::Folder(Folder::new(key, object, free_below(place, places(lines)), tiles))));
            }
        } else {
            let tiles: Vec<_> = inside(value).iter().filter(|tile| self.keeps(tile)).cloned().collect();
            if !tiles.is_empty() {
                let mut folder = object.clone();
                folder.insert("subTiles".into(), tiles.into());
                lines.push(Line::AsWritten(folder.into()));
            }
        }
    }

    /// Adds to a folder what the page cannot have shown of the one in the file.
    fn fill(&mut self, tiles: &mut Vec<Tile>, folder: &Value) {
        for value in inside(folder) {
            if let Some(tile) = Tile::read(value, "", &mut Vec::new()).filter(|_| self.keeps(value)) {
                let place = free_below(tile.place, tiles.iter().map(|tile| tile.place));
                tiles.push(Tile { place, ..tile });
            }
        }
    }

    /// Whether a tile of the file stays: the page cannot have shown it, and it has no place yet.
    fn keeps(&mut self, tile: &Value) -> bool {
        let Some(name) = tile.get("widget").and_then(Value::as_str).filter(|name| (self.unseen)(name)) else { return false };
        let new = self.named.insert(name.to_owned());
        if new {
            self.kept.push(name.to_owned());
        }
        new
    }
}

/// Takes out the tiles that the account does not have any more, and a folder that has no other; returns their names.
fn drop_missing(entries: &mut Vec<Entry>, exists: impl Fn(&str) -> bool) -> Vec<String> {
    let mut dropped = Vec::new();
    let mut is_there = |name: &TileRef| {
        let there = !name.is_own() || exists(name);
        if !there {
            dropped.push(name.to_string());
        }
        there
    };
    entries.retain_mut(|entry| match entry {
        Entry::Tile(tile) => is_there(&tile.name),
        Entry::Folder(folder) => {
            folder.tiles.retain(|tile| is_there(&tile.name));
            folder.drop_cover_outside();
            !folder.tiles.is_empty()
        }
    });
    dropped
}

/// The place itself, or the next one further down that nothing else has.
fn free_below(mut place: Place, others: impl Iterator<Item = Place> + Clone) -> Place {
    while let Some(other) = others.clone().find(|other| other.overlaps(place)).filter(|_| place.y < ROW_MAX) {
        place.y = (other.y + other.h).min(ROW_MAX);
    }
    place
}

fn places(lines: &[Line]) -> impl Iterator<Item = Place> + Clone {
    lines.iter().filter_map(|line| if let Line::Entry(entry) = line { Some(entry.place()) } else { None })
}

fn place_of(entry: &Value) -> Option<Place> {
    Place::read(entry.as_object()?, "", &mut Vec::new())
}

/// The tiles that a folder of a file has, right or not.
fn inside(entry: &Value) -> &[Value] {
    entry.get("folder").and(entry.get("subTiles")).and_then(Value::as_array).map_or(&[], Vec::as_slice)
}

/// Whether an entry of a file is this tile.
fn names(entry: &Value, tile: &TileName) -> bool {
    entry.get("widget").is_some_and(|name| *name == **tile)
}

fn json_of(value: &impl Serialize) -> Value {
    // Only a map whose keys are no texts would fail, and there is none.
    serde_json::to_value(value).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::super::layout_from_page;
    use super::super::tests::{folder, tile, with};
    use super::*;

    fn layout(entries: &[Value]) -> Vec<Entry> {
        layout_from_page(&json!({ "pinned": entries }), |_| true).unwrap()
    }

    fn document(file: &Value) -> Document {
        Document::read(Some(&file.to_string())).unwrap()
    }

    fn name(name: &str) -> TileName {
        name.try_into().unwrap()
    }

    /// The file after a change, or nothing when nothing is to be written.
    fn after(document: Document) -> Option<Value> {
        document.into_text().map(|text| json::parse(&text).unwrap())
    }

    #[test]
    fn an_edit_changes_its_part_of_the_file_and_nothing_else() {
        let mut document = document(&json!({ "version": 1, "title": "T", "pinned": [tile("a", 0, 0)], "now": [], "page": { "pinned": [] } }));
        let merged = document.put_layout(layout(&[tile("a", 4, 0), tile("gone", 0, 3), tile("@anna/list", 0, 6)]), |name| name == "a", |_| false);
        assert_eq!(merged, Merged { kept: vec![], dropped: vec!["gone".into()] });
        let text = r#"{
  "version": 1,
  "title": "T",
  "pinned": [
    { "widget": "a", "x": 4, "y": 0, "w": 4, "h": 3 },
    { "widget": "@anna/list", "x": 0, "y": 6, "w": 4, "h": 3 }
  ],
  "now": [],
  "page": {
    "pinned": []
  }
}
"#;
        assert_eq!(document.into_text().as_deref(), Some(text));
    }

    #[test]
    fn a_file_that_says_the_same_is_not_written() {
        let file = json!({ "pinned": [tile("a", 0, 0)], "page": { "pinned": [tile("a", 0, 0)] } });
        let mut same = document(&file);
        same.put_layout(layout(&[tile("a", 0, 0)]), |_| true, |_| false);
        assert_eq!(same.put_page(Some(vec![Tile::at((&name("a")).into(), Place { x: 0, y: 0, w: 4, h: 3 })]), |_| true), [""; 0]);
        assert!(same.add(&name("a"), Size::default()));
        same.remove(&name("b"));
        assert_eq!(same.into_text(), None);
        assert_eq!(Document::read(None).unwrap().into_text().as_deref(), Some("{\n  \"version\": 1\n}\n"));
        assert_eq!(Document::read(Some("[]")).unwrap_err(), NoBoard::NotObject);
        assert!(matches!(Document::read(Some("{ \"pinned\": [], }")), Err(NoBoard::NotJson(_))));
    }

    #[test]
    fn what_the_page_cannot_have_shown_stays_and_makes_room() {
        let broken = json!({ "widget": "draft", "x": "?" });
        let high = |names: &[&str]| with(folder("high", 0, 9, &names.iter().map(|name| tile(name, 0, 0)).collect::<Vec<_>>()), json!({ "h": 49 }));
        let new = |x, y| with(tile("new", x, y), json!({ "phone": 7, "collapsed": false }));
        let file = json!({ "pinned": [tile("old", 0, 0), new(0, 0), broken, folder("made", 4, 0, &[tile("inside", 0, 0), tile("old-too", 4, 0)]), folder("daily", 8, 0, &[tile("put-in", 0, 0)]), high(&["old-one", "too-high", "a"])] });
        let page = [with(tile("a", 0, 0), json!({ "phone": 1, "collapsed": true })), tile("b", 4, 2), folder("daily", 8, 0, &[tile("c", 0, 0)])];
        let mut document = document(&file);
        let merged = document.put_layout(layout(&page), |_| true, |name| !name.starts_with("old"));
        assert_eq!(merged.kept, ["new", "draft", "inside", "put-in", "too-high"]);
        let daily = folder("daily", 8, 0, &[tile("c", 0, 0), tile("put-in", 0, 3)]);
        assert_eq!(after(document).unwrap()["pinned"], json!([page[0], page[1], daily, new(0, 3), broken, folder("made", 4, 5, &[tile("inside", 0, 0)]), high(&["too-high"])]));
    }

    #[test]
    fn a_folder_goes_with_its_last_tile() {
        let daily = with(folder("daily", 0, 0, &[tile("a", 0, 0), tile("b", 4, 0)]), json!({ "cover": "a" }));
        let one_left = |cover: &str| {
            let mut one = folder("daily", 0, 0, &[tile("b", 4, 0)]);
            if !cover.is_empty() {
                one["cover"] = cover.into();
            }
            one
        };
        let mut document = document(&json!({ "pinned": [] }));
        assert_eq!(document.put_layout(layout(std::slice::from_ref(&daily)), |name| name == "b", |_| false).dropped, ["a"]);
        assert_eq!(after(document), Some(json!({ "pinned": [one_left("")] })));
        let mut document = self::document(&json!({ "pinned": [daily], "page": { "pinned": [tile("a", 0, 0), tile("b", 4, 0)] } }));
        document.remove(&name("a"));
        document.remove(&name("b"));
        assert_eq!(after(document), Some(json!({ "pinned": [], "page": { "pinned": [] } })));
        // What was just put into a folder whose other tiles are gone keeps the folder.
        let mut document = self::document(&json!({ "pinned": [folder("daily", 0, 3, &[tile("gone", 0, 0), tile("b", 4, 0)])] }));
        document.put_layout(layout(&[folder("daily", 0, 0, &[tile("gone", 0, 0)])]), |name| name != "gone", |name| name == "b");
        assert_eq!(after(document), Some(json!({ "pinned": [folder("daily", 0, 3, &[tile("b", 4, 0)])] })));
    }

    #[test]
    fn the_page_has_an_order_of_its_own_or_none() {
        let order = |names: &[&str]| Some(names.iter().map(|name| Tile::at((*name).try_into().unwrap(), Place { x: 0, y: 0, w: 4, h: 3 })).collect());
        let mut changed = document(&json!({ "title": "T" }));
        assert_eq!(changed.put_page(order(&["a", "gone"]), |name| name == "a"), ["gone"]);
        assert_eq!(after(changed), Some(json!({ "title": "T", "page": { "pinned": [tile("a", 0, 0)] } })));
        for (page, left) in [(json!({ "pinned": [], "note": 1 }), json!({ "page": { "note": 1 } })), (json!({ "pinned": [] }), json!({})), (json!(5), json!({}))] {
            let mut document = document(&json!({ "page": page }));
            document.put_page(None, |_| true);
            assert_eq!(after(document), Some(left));
        }
    }

    #[test]
    fn a_new_tile_has_the_first_free_place() {
        let placed = |pinned: Value, w, h| {
            let mut document = document(&json!({ "pinned": pinned }));
            document.add(&name("new"), Size { w, h }).then(|| after(document).map(|file| file["pinned"].as_array().unwrap().last().unwrap().clone()))
        };
        let at = |x: u32, y: u32, w: u32, h: u32| Some(Some(json!({ "widget": "new", "x": x, "y": y, "w": w, "h": h })));
        let rows: Vec<_> = (0..30).map(|at| json!({ "widget": format!("w{at}"), "x": 0, "y": at * 400, "w": 12, "h": 48 })).collect();
        assert_eq!(placed(json!([]), 1, 1), at(0, 0, 2, 1));
        assert_eq!(placed(json!([tile("a", 0, 0), tile("b", 6, 0)]), 2, 2), at(4, 0, 2, 2));
        assert_eq!(placed(json!([tile("a", 0, 0), tile("b", 6, 0)]), 4, 3), at(0, 3, 4, 3));
        assert_eq!(placed(json!(rows), 4, 3), at(0, 48, 4, 3));
        assert_eq!(placed(json!([5, { "widget": "x" }, folder("f", 0, 0, &[])]), 4, 3), at(4, 0, 4, 3));
        assert_eq!(placed(json!([folder("f", 0, 0, &[tile("new", 0, 0)])]), 4, 3), Some(None));
        assert_eq!(placed(json!({}), 4, 3), None);
        // With one tile more, none of them would be shown.
        let many = |count: usize| json!((0..count).map(|at| tile(&format!("w{at}"), 0, 3 * at as u32)).collect::<Vec<_>>());
        assert_eq!((placed(many(199), 4, 3), placed(many(200), 4, 3)), (at(4, 0, 4, 3), None));
    }

    #[test]
    fn a_board_with_too_many_tiles_is_left_alone() {
        let many = json!({ "pinned": [folder("f", 0, 0, &vec![json!({ "widget": "a" }); 300])], "page": { "pinned": [tile("a", 0, 0)] } });
        let mut document = document(&many);
        document.remove(&name("a"));
        assert!(!document.add(&name("new"), Size::default()));
        assert_eq!(document.into_text(), None);
    }
}
