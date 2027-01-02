//! A board as its files describe it.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use tilee_disk::sha256;
use tilee_document::page_problems;
use tilee_rules::board::Board as Layout;
use tilee_rules::manifest::{Kind, Manifest, windows_over_limit};
use tilee_rules::names::TileName;
use tilee_rules::playbook;
use tilee_rules::problems::{Problem, Problems};
use tilee_rules::said::Sentence;
use tilee_rules::say;
use tilee_rules::snapshot::{Path, TileFile};
use tilee_rules::theme::{Looks, Theme};

use crate::memory::{Page, Weight};

/// A board as it was sent last, or as the folder of a hub without accounts has it. It never changes: a board that is
/// sent takes the place of the one before.
///
/// A broken file never keeps it from being shown. What can be read is used, and the rest is in `problems`.
pub struct Board {
    /// What stands on it, and where. A tile of the account's own that is there may be one that cannot be shown.
    pub layout: Layout,
    pub theme: Theme,
    /// The looks of the account's own.
    pub looks: Looks,
    /// The tiles that can be shown.
    pub tiles: BTreeMap<TileName, Tile>,
    pub problems: Vec<Problem>,
    /// The SHA-256 of each file, where there are any to be read.
    pub(crate) files: Option<BTreeMap<Path, String>>,
    /// The tiles that have a folder, whether they can be shown or not.
    folders: BTreeSet<TileName>,
    /// The pages of those that cannot be shown.
    loose_pages: BTreeMap<TileName, Arc<Page>>,
    playbooks: BTreeMap<TileName, Arc<Page>>,
    /// It counts toward what the boards in memory may take, for as long as somebody has it.
    _weight: Weight,
}

pub struct Tile {
    pub manifest: Manifest,
    /// Another one whenever the page shows something else.
    pub revision: String,
    page: Option<Arc<Page>>,
}

/// What the assistant follows for a tile (`playbooks/<tile>.md`), as the workspace has it. Nobody has checked it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Playbook<'a> {
    pub text: &'a str,
    pub sha256: &'a str,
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
        Self {
            layout: Layout::default(),
            theme: Theme::default(),
            looks: Looks::default(),
            tiles: BTreeMap::new(),
            problems,
            files: None,
            folders: BTreeSet::new(),
            loose_pages: BTreeMap::new(),
            playbooks: BTreeMap::new(),
            _weight: weigh(0),
        }
    }

    pub(crate) fn of(files: Files, weigh: impl FnOnce(usize) -> Weight) -> Self {
        let mut problems = Problems::default();
        let layout = files.get(&Path::Board, &mut problems);
        let layout = layout.map(|text| Layout::read(text.text(), |tile| files.folders.contains(tile), &mut problems)).unwrap_or_default();
        let looks = files.texts.iter().filter_map(|(path, text)| if let Path::Look(name) = path { Some((name, text.text())) } else { None });
        let looks = Looks::read(looks, &mut problems);
        let theme = match files.texts.get(&Path::Theme) {
            Some(text) => Theme::read(text.text(), &looks, &mut problems),
            None => {
                match files.unread.get(&Path::Theme) {
                    Some(why) => problems.error("theme.json", why.clone(), ""),
                    None => problems.warning("theme.json", say!("problem.theme_missing"), "; using the default theme"),
                }
                Theme::default()
            }
        };
        let tiles = tiles(&files, &mut problems);
        // Pages and playbooks count by themselves, once for all boards that have them.
        let described = files.texts.iter().filter(|(path, _)| !matches!(path, Path::Tile(_, TileFile::Page) | Path::Playbook(_))).map(|(_, file)| file.text().len()).sum::<usize>();
        let problems = problems.list().into_iter().chain(files.problems).collect();
        let hashes = files.texts.iter().map(|(path, file)| (path.clone(), file.sha256().to_owned())).collect();
        let (mut loose_pages, mut playbooks) = (BTreeMap::new(), BTreeMap::new());
        for (path, text) in files.texts {
            match path {
                Path::Tile(tile, TileFile::Page) if !tiles.contains_key(&tile) => _ = loose_pages.insert(tile, text),
                Path::Playbook(tile) if text.text().len() <= playbook::MAX_BYTES && files.folders.contains(&tile) => _ = playbooks.insert(tile, text),
                _ => {}
            }
        }
        Self { layout, theme, looks, tiles, problems, files: Some(hashes), folders: files.folders, loose_pages, playbooks, _weight: weigh(described) }
    }

    /// Whether the tile has a folder on the board. What it holds is kept for as long as that is so.
    #[must_use]
    pub fn has(&self, tile: &str) -> bool {
        self.folders.contains(tile)
    }

    /// The page that a tile's frame shows, with its revision. Whoever makes a tile sees its page also while its description
    /// is wrong, and the tile is not on the board.
    #[must_use]
    pub fn page(&self, tile: &TileName) -> Option<(&str, &str)> {
        let page = self.tiles.get(tile).map_or_else(|| self.loose_pages.get(tile), |tile| tile.page.as_ref())?;
        Some((page.text(), revision(page.sha256())))
    }

    /// What the assistant follows for a tile. Only a draft has any.
    #[must_use]
    pub fn playbook(&self, tile: &str) -> Option<Playbook<'_>> {
        self.playbooks.get(tile).map(|page| Playbook { text: page.text(), sha256: page.sha256() })
    }

    /// All of them, by their tiles.
    pub fn playbooks(&self) -> impl Iterator<Item = (&TileName, Playbook<'_>)> {
        self.playbooks.iter().map(|(tile, page)| (tile, Playbook { text: page.text(), sha256: page.sha256() }))
    }

    /// Every tile that has a folder.
    pub(crate) fn folders(&self) -> impl Iterator<Item = &TileName> {
        self.folders.iter()
    }

    /// Whether it is what was sent last. One that was never sent, or that the disk lost, says nothing about its tiles.
    #[must_use]
    pub fn is_sent(&self) -> bool {
        self.files.is_some()
    }

    /// Whether the other view has the same. That a draft has playbooks is no difference: what is published never has any.
    #[must_use]
    pub fn is_same_as(&self, other: &Self) -> bool {
        self.is_sent() == other.is_sent() && self.without(|path| matches!(path, Path::Playbook(_))).eq(other.without(|path| matches!(path, Path::Playbook(_))))
    }

    /// Whether the other board has the same files of this tile.
    pub(crate) fn has_same(&self, other: &Self, tile: &TileName) -> bool {
        let of = |board: &Self| [TileFile::Manifest, TileFile::Page].map(|file| board.files.as_ref().and_then(|files| files.get(&Path::Tile(tile.clone(), file)).cloned()));
        of(self) == of(other)
    }

    /// What a page that has shown `before` has to learn of this one.
    pub(crate) fn since(&self, before: &Self) -> Changes<'_> {
        let revised = |name: &TileName, tile: &Tile| before.tiles.get(name).is_some_and(|before| before.revision != tile.revision);
        // Of a page that is another one its tile tells.
        let elsewhere = |path: &Path| matches!(path, Path::Tile(_, TileFile::Page) | Path::Playbook(_));
        Changes {
            tiles: self.tiles.iter().filter(|(name, tile)| revised(name, tile)).map(|(name, tile)| (name, tile.revision.as_str())).collect(),
            board: self.folders != before.folders
                || self.problems != before.problems
                || !self.tiles.keys().eq(before.tiles.keys())
                || !self.without(elsewhere).eq(before.without(elsewhere)),
        }
    }

    fn without(&self, those: impl Fn(&Path) -> bool) -> impl Iterator<Item = (&Path, &String)> {
        self.files.iter().flatten().filter(move |(path, _)| !those(path))
    }
}

/// What differs between a board and the one before it.
pub(crate) struct Changes<'a> {
    /// The tiles that were there and look different now, with their revisions.
    pub tiles: Vec<(&'a TileName, &'a str)>,
    /// Anything else.
    pub board: bool,
}

impl Tile {
    /// The tile that its files make, if it can be shown.
    fn of(files: &Files, name: &TileName, problems: &mut Problems) -> Option<Self> {
        let (described, page) = (Path::Tile(name.clone(), TileFile::Manifest), Path::Tile(name.clone(), TileFile::Page));
        let manifest = files.get(&described, problems).and_then(|text| Manifest::read(text.text(), &described.to_string(), problems));
        let Some(manifest) = manifest else {
            // Whoever mends the one file learns of the other at once.
            own_page(files, &page, problems);
            return None;
        };
        let (shows, page_ignored) = match manifest.kind {
            Kind::Widget => {
                let page = own_page(files, &page, problems)?;
                return Some(Self { manifest, revision: revision(page.sha256()).to_owned(), page: Some(Arc::clone(page)) });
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
        Some(Self { manifest, revision: revision(&sha256(shows.as_bytes())).to_owned(), page: None })
    }
}

/// A tile's page. What of its words cannot be shown in one of the languages is said.
fn own_page<'a>(files: &'a Files, page: &Path, problems: &mut Problems) -> Option<&'a Arc<Page>> {
    let text = files.get(page, problems)?;
    for problem in page_problems(text.text()) {
        problems.warning(&page.to_string(), Sentence::plain(problem), "");
    }
    Some(text)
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

fn revision(sha256: &str) -> &str {
    &sha256[..12]
}
