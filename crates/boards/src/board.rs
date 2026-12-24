//! A board as its files describe it.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use tilee_disk::sha256;
use tilee_rules::manifest::{Kind, Manifest, windows_over_limit};
use tilee_rules::names::TileName;
use tilee_rules::problems::{Problem, Problems};
use tilee_rules::said::Sentence;
use tilee_rules::say;
use tilee_rules::snapshot::{Path, TileFile};
use tilee_rules::theme::Theme;

use crate::shelf::{Page, Weight};

/// A board as it was sent last, or as the folder of a hub without accounts has it. It never changes: a board that is
/// sent takes the place of the one before.
///
/// A broken file never keeps it from being shown. What can be read is used, and the rest is in `problems`.
pub struct Board {
    pub theme: Theme,
    /// The tiles that can be shown.
    pub tiles: BTreeMap<TileName, Tile>,
    pub problems: Vec<Problem>,
    /// The tiles that have a folder, whether they can be shown or not.
    folders: BTreeSet<TileName>,
    /// It counts toward what the boards in memory may take, for as long as somebody has it.
    _weight: Weight,
}

pub struct Tile {
    pub manifest: Manifest,
    /// Another one whenever the page shows something else.
    pub revision: String,
    page: Option<Arc<Page>>,
}

impl Tile {
    /// Its page (`index.html`), when it has one of its own.
    #[must_use]
    pub fn page(&self) -> Option<&str> {
        self.page.as_ref().map(|page| page.text())
    }
}

/// What there is of a board, wherever it is read from.
#[derive(Default)]
pub(crate) struct Files {
    pub texts: BTreeMap<Path, Arc<Page>>,
    /// The tiles that have a folder, also one without files.
    pub folders: BTreeSet<TileName>,
    /// Why a file has no text here, if it is not that there is none.
    pub unread: BTreeMap<Path, Sentence>,
    /// What else is wrong with them.
    pub problems: Vec<Problem>,
}

impl Files {
    fn get(&self, path: &Path, problems: &mut Problems) -> Option<&Arc<Page>> {
        let text = self.texts.get(path);
        if text.is_none() {
            problems.error(&path.to_string(), self.unread.get(path).cloned().unwrap_or_else(|| say!("problem.file_missing")), "");
        }
        text
    }
}

impl Board {
    /// The board when there are no files that could be read.
    pub(crate) fn without_files(problems: Vec<Problem>, weigh: impl FnOnce(usize) -> Weight) -> Self {
        Self { theme: Theme::default(), tiles: BTreeMap::new(), problems, folders: BTreeSet::new(), _weight: weigh(0) }
    }

    pub(crate) fn of(files: Files, weigh: impl FnOnce(usize) -> Weight) -> Self {
        let mut problems = Problems::default();
        let theme = match files.texts.get(&Path::Theme) {
            Some(text) => Theme::read(text.text(), &mut problems),
            None => {
                match files.unread.get(&Path::Theme) {
                    Some(why) => problems.error("theme.json", why.clone(), ""),
                    None => problems.warning("theme.json", say!("problem.theme_missing"), "; using the default theme"),
                }
                Theme::default()
            }
        };
        let tiles = tiles(&files, &mut problems);
        // Its pages count by themselves, once for all boards that have them.
        let described = files.texts.iter().filter(|(path, _)| !matches!(path, Path::Tile(_, TileFile::Page))).map(|(_, file)| file.text().len()).sum::<usize>();
        let problems = problems.list().into_iter().chain(files.problems).collect();
        Self { theme, tiles, problems, folders: files.folders, _weight: weigh(described) }
    }

    /// Whether the tile has a folder on the board. What it holds is kept for as long as that is so.
    #[must_use]
    pub fn has(&self, tile: &str) -> bool {
        self.folders.contains(tile)
    }
}

impl Tile {
    /// The tile that its files make, if it can be shown.
    fn of(files: &Files, name: &TileName, problems: &mut Problems) -> Option<Self> {
        let (described, page) = (Path::Tile(name.clone(), TileFile::Manifest), Path::Tile(name.clone(), TileFile::Page));
        let manifest = files.get(&described, problems).and_then(|text| Manifest::read(text.text(), &described.to_string(), problems));
        let Some(manifest) = manifest else {
            // Whoever mends the one file learns of the other at once.
            files.get(&page, problems);
            return None;
        };
        let (shows, page_ignored) = match manifest.kind {
            Kind::Widget => {
                let page = files.get(&page, problems)?;
                return Some(Self { manifest, revision: revision(page.sha256()), page: Some(Arc::clone(page)) });
            }
            Kind::Embed => (format!("embed\n{}", manifest.embed.as_ref()?.url), say!("problem.embed_html")),
            Kind::Site => {
                let site: &str = manifest.site.as_ref()?;
                (format!("site\n{site}"), say!("problem.site_html", name = site))
            }
            Kind::Script => ("script".to_owned(), say!("problem.script_html")),
            Kind::Memory => ("memory".to_owned(), say!("problem.memory_html")),
        };
        if files.texts.contains_key(&page) {
            problems.warning(&page.to_string(), page_ignored, "");
        }
        Some(Self { manifest, revision: revision(&sha256(shows.as_bytes())), page: None })
    }
}

/// The tiles of a board, by what each of them says and by what a board has only so much of.
fn tiles(files: &Files, problems: &mut Problems) -> BTreeMap<TileName, Tile> {
    let mut tiles: BTreeMap<TileName, Tile> = BTreeMap::new();
    for name in &files.folders {
        let Some(tile) = Tile::of(files, name, problems) else { continue };
        let memory = |tile: &Tile| tile.manifest.kind == Kind::Memory;
        match tiles.iter().find(|(_, other)| memory(&tile) && memory(other)) {
            Some((first, _)) => problems.error(&described(name), say!("problem.memory_twice", name = &**first), ""),
            None => _ = tiles.insert(name.clone(), tile),
        }
    }
    // One that runs at a connector keeps no workspace awake.
    let here = tiles.iter().filter(|(_, tile)| tile.manifest.runs_at.is_none());
    let windows = here.filter_map(|(name, tile)| Some((&**name, tile.manifest.refresh.as_ref()?.window.as_ref()?)));
    let over: Vec<_> = windows_over_limit(windows).into_iter().map(|(name, why)| (name.to_owned(), why)).collect();
    for (name, why) in over {
        problems.error(&described(&name), Sentence::plain(why), "");
        if let Some(refresh) = tiles.get_mut(name.as_str()).and_then(|tile| tile.manifest.refresh.as_mut()) {
            refresh.window = None;
        }
    }
    tiles
}

fn described(tile: &str) -> String {
    format!("widgets/{tile}/widget.json")
}

fn revision(sha256: &str) -> String {
    sha256[..12].to_owned()
}
