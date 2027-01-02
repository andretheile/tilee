//! A tile as its files are in the folder now, with the look of the board and its place there.

use std::collections::BTreeMap;
use std::sync::LazyLock;

use serde_json::{Value, json};
use tilee_document::{Documents, ScriptsFrom};
use tilee_rules::Language;
use tilee_rules::board::Board as Places;
use tilee_rules::manifest::{Manifest, Size};
use tilee_rules::names::TileName;
use tilee_rules::problems::Problems;
use tilee_rules::snapshot::{FILE_MAX_BYTES, Path};
use tilee_rules::theme::{Looks, Theme, Tokens};
use tilee_workspace::fenced::{Colours, Shows, View};
use tilee_workspace::request::Failure;

use super::{BOARD, TILES, fonts, frames};
use crate::repo::{MARKS, Place, Repository, is_marked};
use crate::secrets::Values;
use crate::users::no_answer;

static DOCUMENTS: LazyLock<Documents> = LazyLock::new(|| Documents::new(BOARD, TILES, ScriptsFrom::Hub));

pub struct Tile {
    name: TileName,
    manifest: Manifest,
    page: String,
    size: Size,
    tokens: Tokens,
    /// The same as the tile is told them: `light` and `dark`.
    sides: Value,
    /// CSS of the person's own for their tiles.
    own_css: String,
}

/// The board on which the tile is, as whoever looks at it has it.
pub struct Board<'a> {
    pub language: Language,
    /// The tokens of its light or dark side, as the tile is told them.
    pub theme: &'a Value,
    /// How it differs from the one of the tile's person; empty for that itself.
    pub differs: &'static str,
}

impl Board<'_> {
    fn word(&self, name: &str) -> &str {
        self.theme[name].as_str().unwrap_or_default()
    }

    pub fn is_dark(&self) -> bool {
        self.word("mode") == "dark"
    }

    pub fn colours(&self) -> Colours {
        let colour = |name: &str| self.word(name).to_owned();
        Colours { page: colour("bg"), card: colour("surface"), text: colour("fg"), quiet: colour("muted") }
    }
}

/// Which files of a tile are looked at.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Of {
    /// Its own.
    Tile,
    /// Those that the builder makes of the tile and its newer version.
    Update,
}

impl Of {
    fn folder(self, name: &TileName) -> String {
        match self {
            Self::Tile => format!("widgets/{name}"),
            Self::Update => format!("updates/{name}/merged"),
        }
    }
}

impl Tile {
    /// Reads it, or says why there is nothing to be drawn. `secrets`: a page with one of them never leaves the folder.
    pub async fn read(repository: &Repository, secrets: &Values, name: &TileName, of: Of) -> Result<Self, Failure> {
        let folder = of.folder(name);
        let (manifest_file, page_file) = (format!("{folder}/widget.json"), format!("{folder}/index.html"));
        let found = repository.find(Place::Folder, &["board.json", "theme.json", "looks/*.json", &manifest_file, &page_file]).await?;
        let read = repository.read(Place::Folder, &found, FILE_MAX_BYTES as u64).await?;
        let mut files: BTreeMap<_, _> = read.into_iter().map(|(path, bytes)| (path, String::from_utf8_lossy(&bytes).into_owned())).collect();
        let mut problems = Problems::default();
        let manifest = files.remove(&manifest_file).ok_or_else(|| no_answer("no_tile", format!("there is no {manifest_file}, so there is no such tile")))?;
        let manifest = Manifest::read(&manifest, &manifest_file, &mut problems).ok_or_else(|| {
            let why = std::mem::take(&mut problems).list().into_iter().next().map_or_else(|| "it cannot be read".to_owned(), |problem| problem.message);
            no_answer("bad_tile", format!("{manifest_file} makes no tile: {why}"))
        })?;
        if !manifest.kind.has_own_page() {
            return Err(no_answer("no_page", format!("{name} has no page of its own: what it shows comes from elsewhere, so there is nothing to draw here")));
        }
        let page = files.remove(&page_file).ok_or_else(|| no_answer("no_page", format!("there is no {page_file} of at most 1 MB, so the tile shows nothing")))?;
        if let Some(secret) = secrets.first_in(&page) {
            let why = format!("{page_file} contains the value of the secret {secret}, so it does not go to the board; a secret never goes into a widget file");
            return Err(no_answer("secret_in_page", why));
        }
        if of == Of::Update && is_marked(&page) {
            return Err(no_answer("not_merged", format!("{page_file} still has places that both versions changed, between `{}` and `{}`", MARKS[0], MARKS[1])));
        }

        // What is wrong in these is for `bin/board check` to say, and the board shows the tile all the same.
        let mut problems = Problems::default();
        let files: BTreeMap<_, _> = files.into_iter().filter_map(|(path, text)| Some((Path::read(&path)?, text))).collect();
        let looks = files.iter().filter_map(|(path, text)| if let Path::Look(name) = path { Some((name, text.as_str())) } else { None });
        let looks = Looks::read(looks, &mut problems);
        let theme = files.get(&Path::Theme).map(|text| Theme::read(text, &looks, &mut problems)).unwrap_or_default();
        let board = files.get(&Path::Board).map(|text| Places::read(text, |_| true, &mut problems)).unwrap_or_default();
        let place = board.tiles().find(|tile| *tile.name == **name).map(|tile| Size { w: tile.place.w, h: tile.place.h });
        let tokens = theme.tokens_of(name);
        let sides = serde_json::to_value(&tokens).unwrap_or_default();
        Ok(Self { name: name.clone(), size: place.unwrap_or(manifest.size), manifest, page, own_css: theme.css_for_own_tiles().to_owned(), tokens, sides })
    }

    /// Its person's own first, which is light where it follows the device. Then it is dark, and then it is in the other
    /// language, for a tile that has the words of both.
    pub fn boards(&self, language: Language) -> Vec<Board<'_>> {
        let [light, dark] = [&self.sides["light"], &self.sides["dark"]];
        let mut boards = vec![Board { language, theme: light, differs: "" }];
        // One that is always dark has the same on both sides.
        if light != dark {
            boards.push(Board { language, theme: dark, differs: "in the dark" });
        }
        if self.manifest.en.is_some() && self.manifest.de.is_some() {
            let (other, differs) = if language == Language::De { (Language::En, "in English") } else { (Language::De, "in German") };
            boards.push(Board { language: other, theme: light, differs });
        }
        boards
    }

    pub fn title(&self, language: Language) -> &str {
        self.manifest.title_in(language)
    }

    /// The fonts of the look, as the tile is told them.
    pub fn fonts(&self) -> Option<Value> {
        fonts::told(self.word("style"))
    }

    /// What is the same on both sides.
    fn word(&self, name: &str) -> &str {
        self.sides["light"][name].as_str().unwrap_or_default()
    }

    /// On one of its boards, with what the person wrote for their own tiles.
    pub fn css(&self, board: &Board<'_>) -> String {
        self.with_own(self.tokens.tile_css_in(board.theme["mode"] == "dark"))
    }

    fn with_own(&self, css: String) -> String {
        if self.own_css.is_empty() { css } else { css + "\n" + &self.own_css }
    }

    /// The document of its frame and the headers that go with it, as the hub makes them. `pictures`: where each that was
    /// given to the tile is found.
    pub fn document(&self, language: Language, pictures: &BTreeMap<String, String>) -> (Vec<(String, String)>, String) {
        let look = self.with_own(self.tokens.tile_css());
        let tile = tilee_document::Tile { name: &self.name, page: &self.page, language: Some(language), theme: &self.tokens, look: &look, pictures, lacks_scripts: false };
        let headers = DOCUMENTS.headers().iter().map(|(name, value)| ((*name).to_owned(), value.clone()));
        let document = DOCUMENTS.answer("", None, &tile, |_| false).document;
        (headers.chain([("content-type".to_owned(), "text/html; charset=utf-8".to_owned())]).collect(), document.unwrap_or_default())
    }

    /// The frames in which its person meets it.
    pub fn views(&self, board: &Board<'_>) -> Vec<View> {
        let mut views = frames::views(self.word("style"), self.word("density") == "compact", self.size, self.manifest.opens);
        for view in views.iter_mut().filter(|view| view.shows == Shows::Line) {
            view.says.push(self.theme_on_a_line(board));
        }
        views
    }

    /// One line of the list is on the page's own colour, and has no room at its sides, as the page has it (`lineTokens` in
    /// shell/src/shared/looks/tones.ts).
    fn theme_on_a_line(&self, board: &Board<'_>) -> Value {
        let mut theme = board.theme.clone();
        theme["surface"] = theme["bg"].clone();
        theme["gap"] = 0.into();
        json!({ "type": "board:theme", "theme": theme, "look": self.css(board) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::repo::tests::Workspace;
    use crate::secrets::tests::{secrets, set};

    #[tokio::test]
    async fn it_is_as_its_files_are_now_on_the_board_that_there_is() {
        let folder = tempfile::tempdir().unwrap();
        let secrets = secrets(folder.path());
        set(&secrets, "API_KEY", "sesame-93ab");
        let workspace = Workspace::new();
        let read = async |name: &str| Tile::read(&workspace.repository, &secrets.values(), &name.try_into().unwrap(), Of::Tile).await;
        let refused = async |name: &str| read(name).await.err().unwrap().code;

        assert_eq!(refused("seen").await, "no_tile");
        workspace.write("widgets/seen/widget.json", "{");
        assert_eq!(refused("seen").await, "bad_tile");
        workspace.write("widgets/seen/widget.json", &json!({ "title": "Seen", "de": { "title": "Gesehen" }, "size": { "w": 3, "h": 2 } }).to_string());
        assert_eq!(refused("seen").await, "no_page");
        workspace.write("widgets/seen/index.html", "<p>sesame-93ab</p>");
        assert_eq!(refused("seen").await, "secret_in_page");
        workspace.write("widgets/page/widget.json", &json!({ "title": "Page", "kind": "embed", "embed": { "url": "https://example.org" } }).to_string());
        assert_eq!(refused("page").await, "no_page");

        // Without a board of its own it stands on the first one, at its own size.
        workspace.write("widgets/seen/index.html", "<p>Hi</p>");
        let tile = read("seen").await.unwrap();
        assert_eq!((tile.title(Language::En), tile.title(Language::De)), ("Seen", "Gesehen"));
        assert!(tile.fonts().is_some(), "those of the look a board has that chose none");
        let views = |tile: &Tile| tile.views(&tile.boards(Language::En)[0]);
        let frames = |tile: &Tile| views(tile).iter().filter(|view| view.is_pictured).map(|view| (view.width, view.height)).collect::<Vec<_>>();
        let before = frames(&tile);
        assert_eq!((before.len(), views(&tile).len()), (4, 5), "and in one line, for a folder's cover");
        // Light and dark, where the device of its person says which, and in one language, as it has the words of one.
        workspace.write("theme.json", &json!({ "version": 1, "mode": "auto", "style": "day" }).to_string());
        let tile = read("seen").await.unwrap();
        assert_eq!(tile.fonts(), None);
        let boards = |tile: &Tile| tile.boards(Language::De).iter().map(|board| (board.language, board.is_dark(), board.differs)).collect::<Vec<_>>();
        assert_eq!(boards(&tile), [(Language::De, false, ""), (Language::De, true, "in the dark")]);
        let (headers, document) = tile.document(Language::De, &BTreeMap::new());
        assert!(headers.iter().any(|(name, value)| name == "content-security-policy" && value.contains(&format!("frame-ancestors {BOARD}"))));
        assert!(document.contains("<p>Hi</p>") && document.contains("board"));

        workspace.write("theme.json", &json!({ "version": 1, "mode": "dark", "style": "terminal" }).to_string());
        let folder = json!({ "folder": "f", "x": 0, "y": 0, "w": 3, "h": 3, "subTiles": [{ "widget": "seen", "x": 0, "y": 0, "w": 6, "h": 4 }] });
        workspace.write("board.json", &json!({ "version": 1, "title": "B", "pinned": [folder] }).to_string());
        let tile = read("seen").await.unwrap();
        assert!(tile.fonts().is_some() && frames(&tile) != before);
        assert_eq!(boards(&tile), [(Language::De, true, "")]);
        let page = |tile: &Tile| tile.boards(Language::En)[0].colours().page;
        assert!(page(&tile).starts_with('#'));
        // A look that is all in one line for each tile shows that line too.
        workspace.write("theme.json", &json!({ "version": 1, "style": "lines" }).to_string());
        let tile = read("seen").await.unwrap();
        assert_eq!(frames(&tile).len(), 6);
        let on_lines: Vec<_> = views(&tile).into_iter().flat_map(|view| view.says).map(|says| (says["theme"]["surface"].clone(), says["theme"]["gap"].clone())).collect();
        assert_eq!(on_lines, [(json!(page(&tile)), json!(0)), (json!(page(&tile)), json!(0))]);

        workspace.write("widgets/seen/widget.json", &json!({ "title": "Seen", "en": { "title": "Seen" }, "de": { "title": "Gesehen" } }).to_string());
        assert_eq!(boards(&read("seen").await.unwrap()).last().unwrap(), &(Language::En, false, "in English"));

        // The builder makes one of it and its newer version.
        let update = async || Tile::read(&workspace.repository, &secrets.values(), &"seen".try_into().unwrap(), Of::Update).await;
        assert_eq!(update().await.err().unwrap().code, "no_tile");
        workspace.write("updates/seen/merged/widget.json", r#"{"title":"Merged"}"#);
        workspace.write("updates/seen/merged/index.html", &format!("{}\n<p>", MARKS[0]));
        assert_eq!(update().await.err().unwrap().code, "not_merged");
        workspace.write("updates/seen/merged/index.html", "<p>");
        assert_eq!(update().await.unwrap().title(Language::En), "Merged");
    }
}
