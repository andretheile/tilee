//! A board as its files describe it.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use serde::Deserialize;
use tilee_disk::sha256;
use tilee_rules::manifest::Kind;
use tilee_rules::names::{PublishedFrom, TileName};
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
    pub kind: Kind,
    /// The form of the contents that its page reads.
    pub data_version: i64,
    /// The source that publishes it from outside. What goes wrong in its page is that source's, and not told.
    pub published: Option<PublishedFrom>,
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
        let tiles = files.folders.iter().filter_map(|name| Some((name.clone(), Tile::of(&files, name, &mut problems)?))).collect();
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
    published: Option<PublishedFrom>,
}

#[derive(Deserialize)]
struct Embed {
    url: String,
}

fn first() -> i64 {
    1
}

impl Tile {
    /// The tile that its files make, if it can be shown.
    fn of(files: &Files, name: &TileName, problems: &mut Problems) -> Option<Self> {
        let (manifest, page) = (Path::Tile(name.clone(), TileFile::Manifest), Path::Tile(name.clone(), TileFile::Page));
        let described: Option<Described> = files.get(&manifest, problems).and_then(|text| serde_json::from_str(text.text()).ok());
        let has_own_page = described.as_ref().is_none_or(|described| described.kind.has_own_page());
        let own_page = if has_own_page { files.get(&page, problems) } else { None };
        let described = described?;
        // Whatever else it shows, its page is ignored.
        if !has_own_page && files.texts.contains_key(&page) {
            let ignored = match described.kind {
                Kind::Embed => say!("problem.embed_html"),
                Kind::Site => say!("problem.site_html", name = described.site.as_deref().unwrap_or_default()),
                Kind::Script => say!("problem.script_html"),
                Kind::Memory | Kind::Widget => say!("problem.memory_html"),
            };
            problems.warning(&page.to_string(), ignored, "");
        }
        let mut shows_host = None;
        let revision = match described.kind {
            Kind::Widget => revision(own_page?.sha256()),
            Kind::Embed => {
                let url = &described.embed.as_ref()?.url;
                shows_host = host(url);
                revision(&sha256(format!("embed\n{url}").as_bytes()))
            }
            Kind::Site => revision(&sha256(format!("site\n{}", described.site.as_ref()?).as_bytes())),
            Kind::Memory => revision(&sha256(b"memory")),
            Kind::Script => revision(&sha256(b"script")),
        };
        Some(Self { kind: described.kind, data_version: described.data_version, published: described.published, revision, shows_host, page: own_page.cloned() })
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
