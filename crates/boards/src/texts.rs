//! The files of a board that the hub keeps itself, while they are changed.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;

use serde_json::json;
use tilee_history::History;
use tilee_kit::{Answer, Log};
use tilee_rules::Language;
use tilee_rules::board::{Document, NoBoard};
use tilee_rules::json::file_text;
use tilee_rules::manifest::Manifest;
use tilee_rules::names::TileName;
use tilee_rules::problems::Problems;
use tilee_rules::snapshot::{Path, TILES_MAX, TileFile};
use tilee_rules::theme::{Theme, take_off};
use tilee_views::{View, Views};

use crate::upload::too_large;
use crate::{BoardFiles, Both};

#[derive(Clone, Default, PartialEq)]
pub(crate) struct Texts {
    files: BTreeMap<Path, Arc<str>>,
    /// What is damaged on the disk, with no copy of it anywhere. A change is not to be what loses it for good.
    lost: BTreeSet<String>,
}

/// The two files of a tile, as far as there are both.
#[derive(Clone, Default)]
pub(crate) struct TileTexts {
    pub manifest: Option<Arc<str>>,
    pub page: Option<Arc<str>>,
}

impl Both<Option<Texts>> {
    /// The files of both views; `None` where nothing was ever stored. One that is damaged is taken from wherever the hub has
    /// it too. The playbooks of a workspace's draft are left out: a board on the hub has no assistant to follow them.
    pub fn read(views: &Views, history: &History, account: &str, log: &Log) -> anyhow::Result<Self> {
        let stored = Both { draft: views.read(account, View::Draft)?, published: views.read(account, View::Published)? };
        let whole = [&stored.draft, &stored.published].into_iter().flatten().flat_map(|stored| &stored.files);
        let whole: HashMap<&str, &str> = whole.filter_map(|file| Some((file.recorded.sha256.as_str(), file.text.as_deref()?))).collect();
        let read = |view: View| -> anyhow::Result<Option<Texts>> {
            let Some(stored) = stored.of(view) else { return Ok(None) };
            let mut texts = Texts::default();
            // Nobody can say what there was.
            texts.lost.extend(stored.unrecorded.iter().map(|_| ".snapshot.json".to_owned()));
            let mut found = 0;
            for file in &stored.files {
                let Some(path) = Path::read(&file.path).filter(|path| !matches!(path, Path::Playbook(_))) else { continue };
                let sha256 = file.recorded.sha256.as_str();
                let copy = match whole.get(sha256) {
                    Some(text) => Some((*text).to_owned()),
                    None => history.text(account, sha256)?.or_else(|| views.copy(sha256)),
                };
                found += u32::from(file.text.is_none() && copy.is_some());
                match copy {
                    Some(text) => _ = texts.files.insert(path, text.into()),
                    None => _ = texts.lost.insert(file.path.clone()),
                }
            }
            if found > 0 || !texts.lost.is_empty() {
                let lost = texts.lost.iter().take(5).map(String::as_str).collect::<Vec<_>>().join(", ");
                log.warn("boards.damaged", &[("account", &format_args!("@{account}")), ("view", &view), ("found", &found), ("lost", &lost)]);
            }
            Ok(Some(texts))
        };
        Ok(Both { draft: read(View::Draft)?, published: read(View::Published)? })
    }
}

impl Texts {
    /// The board that an account begins with: the standard look, written out, and no tile.
    pub fn first(language: Language) -> Self {
        let title = match language {
            Language::En => "My board",
            Language::De => "Mein Board",
        };
        let board = json!({ "version": 1, "title": title, "pinned": [] });
        let files = [(Path::Board, board), (Path::Theme, json!(Theme::default()))];
        Self { files: files.into_iter().filter_map(|(path, value)| Some((path, file_text(&value, None)?.into()))).collect(), lost: BTreeSet::new() }
    }

    /// Other files, whole, such as those of an earlier state.
    pub fn of(files: BTreeMap<Path, Arc<str>>) -> Self {
        Self { files, lost: BTreeSet::new() }
    }

    pub(crate) fn into_files(self) -> BoardFiles {
        BoardFiles { files: self.files, damaged: self.lost }
    }

    pub fn files(&self) -> &BTreeMap<Path, Arc<str>> {
        &self.files
    }

    /// How much text it has that is not in the same place of the other.
    pub(crate) fn new_bytes(&self, before: &Self) -> u64 {
        self.files.iter().filter(|(path, text)| before.files.get(path) != Some(text)).map(|(_, text)| text.len() as u64).sum()
    }

    pub fn lost(&self) -> &BTreeSet<String> {
        &self.lost
    }

    /// The tiles that have a folder, also one in which everything is damaged.
    pub fn tiles(&self) -> BTreeSet<TileName> {
        let lost = self.lost.iter().filter_map(|path| Path::read(path)?.tile().cloned());
        self.files.keys().filter_map(Path::tile).cloned().chain(lost).collect()
    }

    pub fn tile(&self, tile: &TileName) -> Option<TileTexts> {
        let file = |file| self.files.get(&Path::Tile(tile.clone(), file)).cloned();
        let texts = TileTexts { manifest: file(TileFile::Manifest), page: file(TileFile::Page) };
        (texts.manifest.is_some() || texts.page.is_some()).then_some(texts)
    }

    /// Changes the arrangement. A file that says the same as before stays as it is written.
    pub fn arrange<T>(&mut self, change: impl FnOnce(&mut Document) -> T) -> Result<T, NoBoard> {
        let mut board = Document::read(self.files.get(&Path::Board).map(|text| &**text))?;
        let made = change(&mut board);
        if let Some(text) = board.into_text() {
            self.files.insert(Path::Board, text.into());
        }
        Ok(made)
    }

    pub(crate) fn dress(&mut self, theme: &Theme) {
        if let Some(text) = file_text(&json!(theme), self.files.get(&Path::Theme).map(|text| &**text)) {
            self.files.insert(Path::Theme, text.into());
        }
    }

    pub(crate) fn looks(&self) -> usize {
        self.files.keys().filter(|path| matches!(path, Path::Look(_))).count()
    }

    /// Writes a look of the person's own, or takes it away, and off the board if that wears it.
    pub(crate) fn put_look(&mut self, name: &TileName, text: Option<Arc<str>>) {
        let path = Path::Look(name.clone());
        self.lost.remove(&path.to_string());
        if let Some(text) = text {
            self.files.insert(path, text);
            return;
        }
        self.files.remove(&path);
        if let Some(theme) = self.files.get(&Path::Theme).and_then(|theme| take_off(theme, name)) {
            self.files.insert(Path::Theme, theme.into());
        }
    }

    /// Puts these files in the place of the tile's, if there were any.
    pub fn put(&mut self, tile: &TileName, texts: TileTexts) {
        for (file, text) in [(TileFile::Manifest, texts.manifest), (TileFile::Page, texts.page)] {
            let path = Path::Tile(tile.clone(), file);
            self.lost.remove(&path.to_string());
            match text {
                Some(text) => _ = self.files.insert(path, text),
                None => _ = self.files.remove(&path),
            }
        }
    }

    /// Puts a tile that it has in the first free place, if it is not on the board yet. False when the file is no board to add
    /// to, and 413 `board_full` when no other tile fits on it: nobody would ever see this one.
    pub fn place(&mut self, tile: &TileName) -> Answer<bool> {
        let manifest = self.tile(tile).and_then(|texts| texts.manifest).and_then(|text| described(&text));
        let size = manifest.map(|manifest| manifest.size).unwrap_or_default();
        let placed = self.arrange(|board| (board.add(tile, size), board.is_full()));
        match placed {
            Ok((false, true)) => Err(too_large("board_full", format!("A board has at most {TILES_MAX} tiles. Take one off first."))),
            Ok((is_there, _)) => Ok(is_there),
            Err(_) => Ok(false),
        }
    }
}

/// What the file says of a tile, if it can be shown.
pub(crate) fn described(manifest: &str) -> Option<Manifest> {
    Manifest::read(manifest, "widget.json", &mut Problems::default())
}
