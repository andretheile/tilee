//! The board as it goes between a workspace and the hub: which files of it, and how much of them. A workspace
//! sends its board as it is in its folder (the draft) and as it was committed last (published); the hub hands
//! a board that it kept itself to a new workspace.

use std::collections::BTreeMap;
use std::fmt;

use crate::names::TileName;
use crate::taken;

/// Of one file.
pub const FILE_MAX_BYTES: usize = 1024 * 1024;
/// Of a board's files together.
pub const MAX_BYTES: usize = 8 * 1024 * 1024;
/// Those in its folders among them. A board with more is not laid out.
pub const TILES_MAX: usize = 200;
/// So many looks of a person's own a board has at most.
pub const LOOKS_MAX: usize = 12;
/// So many things that are wrong with a board go with it.
pub const PROBLEMS_MAX: usize = 50;
/// So many files that a workspace did not take of a board that the hub handed over are named, each with why.
pub const NOT_TAKEN_MAX: usize = 500;

/// A file of a board, by its path in a workspace; in the order in which they are sent.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Path {
    /// `board.json`
    Board,
    /// `theme.json`
    Theme,
    /// `looks/<name>.json`, a look of the person's own. It is named as a tile is.
    Look(TileName),
    /// `widgets/<name>/widget.json` or `widgets/<name>/index.html`
    Tile(TileName, TileFile),
    /// `playbooks/<name>.md`, what the assistant follows for a tile. Its owner reads it with the draft, and no
    /// published board has it.
    Playbook(TileName),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum TileFile {
    Manifest,
    Page,
}

impl TileFile {
    fn name(self) -> &'static str {
        match self {
            Self::Manifest => "widget.json",
            Self::Page => "index.html",
        }
    }
}

impl Path {
    /// The file of a board that this path names; `None` for any other path.
    pub fn read(path: &str) -> Option<Self> {
        match path {
            "board.json" => return Some(Self::Board),
            "theme.json" => return Some(Self::Theme),
            _ => {}
        }
        let (folder, rest) = path.split_once('/')?;
        match folder {
            "looks" => Some(Self::Look(rest.strip_suffix(".json")?.try_into().ok()?)),
            "widgets" => {
                let (tile, file) = rest.split_once('/')?;
                let file = [TileFile::Manifest, TileFile::Page].into_iter().find(|one| one.name() == file)?;
                Some(Self::Tile(tile.try_into().ok()?, file))
            }
            "playbooks" => Some(Self::Playbook(rest.strip_suffix(".md")?.try_into().ok()?)),
            _ => None,
        }
    }

    /// The tile that the file is of.
    pub fn tile(&self) -> Option<&TileName> {
        match self {
            Self::Board | Self::Theme | Self::Look(_) => None,
            Self::Tile(tile, _) | Self::Playbook(tile) => Some(tile),
        }
    }
}

impl fmt::Display for Path {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Board => f.write_str("board.json"),
            Self::Theme => f.write_str("theme.json"),
            Self::Look(look) => write!(f, "looks/{look}.json"),
            Self::Tile(tile, file) => write!(f, "widgets/{tile}/{}", file.name()),
            Self::Playbook(tile) => write!(f, "playbooks/{tile}.md"),
        }
    }
}

/// What the hub's board gives to a new workspace.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct HandOver {
    pub files: BTreeMap<Path, String>,
    /// The tiles that are not given, each with why.
    pub left: BTreeMap<TileName, String>,
}

impl HandOver {
    /// Of a board's files on the hub, those that go into the workspace. A tile that is `from_elsewhere`, which
    /// came from the library or a gallery and is as it was taken, is judged as a take is. Every other tile is
    /// the account's own and goes as it is, whatever files it has and whatever its `from` says.
    ///
    /// The hub gives by this, and the workspace takes by the same.
    pub fn of(files: impl IntoIterator<Item = (Path, String)>, from_elsewhere: impl Fn(&TileName) -> bool) -> Self {
        let mut files: BTreeMap<_, _> = files.into_iter().filter(|(path, _)| !matches!(path, Path::Playbook(_))).collect();
        let elsewhere: Vec<_> = files.keys().filter_map(Path::tile).filter(|tile| from_elsewhere(tile)).cloned().collect();
        let mut left = BTreeMap::new();
        for tile in elsewhere {
            let paths = [TileFile::Page, TileFile::Manifest].map(|file| Path::Tile(tile.clone(), file));
            let [page, manifest] = paths.each_ref().map(|path| files.get(path).map(String::as_str));
            if let Err(why) = taken::judge_shown(page, manifest) {
                files.retain(|path, _| !paths.contains(path));
                left.entry(tile).or_insert(why);
            }
        }
        Self { files, left }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_board_has_these_files_and_no_other() {
        for path in ["board.json", "theme.json", "looks/old-cookbook.json", "widgets/todo/index.html", "widgets/a-1/widget.json", "playbooks/todo.md"] {
            assert_eq!(Path::read(path).unwrap().to_string(), path);
        }
        let too_long = format!("widgets/{}/index.html", "a".repeat(41));
        for path in [
            "AGENTS.md",
            "widgets/todo/refresh.mjs",
            "widgets/todo/sub/index.html",
            "widgets/Todo/index.html",
            "widgets/-x/index.html",
            &too_long,
            ".board/config.json",
            "node_modules/x/index.html",
            "widgets/todo/../board.json",
            "/board.json",
            "widgets//index.html",
            "manual/storage.md",
            "examples/connect/widget.json",
            "playbooks/a/b.md",
            "playbooks/.md",
            "playbooks/todo.txt",
            "looks/a.css",
            "looks/.json",
            "looks/a/b.json",
        ] {
            assert_eq!(Path::read(path), None, "{path}");
        }
        assert_eq!(Path::read("playbooks/todo.md").unwrap().tile().map(|tile| &**tile), Some("todo"));
    }

    #[test]
    fn they_are_sent_in_one_order() {
        let mut paths: Vec<_> = ["playbooks/a.md", "widgets/b/widget.json", "widgets/a/index.html", "theme.json", "looks/z.json", "widgets/a/widget.json", "board.json"]
            .iter()
            .filter_map(|path| Path::read(path))
            .collect();
        paths.sort();
        let sorted: Vec<_> = paths.iter().map(Path::to_string).collect();
        assert_eq!(sorted, ["board.json", "theme.json", "looks/z.json", "widgets/a/widget.json", "widgets/a/index.html", "widgets/b/widget.json", "playbooks/a.md"]);
    }

    #[test]
    fn a_tile_from_elsewhere_is_judged_as_a_take_and_an_own_one_goes_as_it_is() {
        let manifest = |fields: serde_json::Value| {
            let mut manifest = json!({ "version": 1, "title": "T", "from": { "entry": "le_abcdefghijkl", "version": 1, "by": "M" } });
            manifest.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
            manifest.to_string()
        };
        let page = || "<p/>".to_owned();
        let files = [
            ("board.json", "{}".to_owned()),
            ("widgets/queries/index.html", page()),
            ("widgets/queries/widget.json", manifest(json!({ "queries": {} }))),
            ("widgets/project/index.html", page()),
            ("widgets/project/widget.json", manifest(json!({ "project": "coach" }))),
            ("widgets/large/index.html", "x".repeat(256 * 1024 + 1)),
            ("widgets/large/widget.json", manifest(json!({}))),
            ("widgets/pageless/widget.json", manifest(json!({}))),
            // Its script is not among a board's files, and the workspace does not get it: the tile goes without.
            ("widgets/script/index.html", page()),
            ("widgets/script/widget.json", manifest(json!({ "refresh": { "command": "./refresh.mjs" } }))),
            ("widgets/mine/index.html", page()),
            ("widgets/mine/widget.json", manifest(json!({ "queries": {} }))),
            ("widgets/my-site/widget.json", manifest(json!({ "kind": "site", "site": "notes" }))),
            ("playbooks/mine.md", page()),
        ];
        let files = files.map(|(path, text)| (Path::read(path).unwrap(), text));
        let given = HandOver::of(files, |tile| !tile.starts_with("mine") && !tile.starts_with("my-"));
        let paths: Vec<_> = given.files.keys().map(Path::to_string).collect();
        assert_eq!(
            paths,
            ["board.json", "widgets/mine/widget.json", "widgets/mine/index.html", "widgets/my-site/widget.json", "widgets/script/widget.json", "widgets/script/index.html"]
        );
        let left: Vec<_> = given.left.iter().map(|(tile, why)| (&**tile, why.as_str())).collect();
        assert_eq!(
            left,
            [
                ("large", "index.html is larger than 256 KB"),
                ("pageless", "a tile from the library lacks index.html or widget.json"),
                ("project", "widget.json names a project that is not a project of packages that goes with it, which an entry may not"),
                ("queries", "widget.json declares queries, which an entry may not have"),
            ]
        );
    }
}
