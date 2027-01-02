//! What can be changed on a board, and what each change makes of its files where the hub keeps them itself. In a workspace
//! its runner makes the same of them.

use std::collections::BTreeMap;
use std::sync::Arc;

use schemars::JsonSchema;
use serde::Serialize;
use serde_json::{Map, Value, json};
use tilee_history::State;
use tilee_kit::secrets::random_id;
use tilee_kit::{Answer, Refusal};
use tilee_rules::board::{Entry, NoBoard, Tile};
use tilee_rules::names::TileName;
use tilee_rules::said::{Said, Sentence};
use tilee_rules::say;
use tilee_rules::snapshot::{LOOKS_MAX, Path, TILES_MAX};
use tilee_rules::taken::File;
use tilee_rules::theme::Theme;
use tilee_rules::triggers::{self, BoardEdit, Instructions, LibraryTake, Needed, Restore};
use tilee_workspaces::{Trigger, Why};

use crate::Both;
use crate::origins::Origin;
use crate::texts::{Texts, TileTexts};
use crate::upload::{too_large, too_many_looks};

/// What is to be different on a board.
#[derive(Clone, Debug)]
pub enum Edit {
    /// Where everything stands. A tile that is not named goes off the board, and stays where the others are kept.
    Layout(Vec<Entry>),
    /// The order of the owner's public page; `None` has it follow the board again.
    Page(Option<Vec<Tile>>),
    Theme(Theme),
    /// The standard look, which the server gives a board once. Nobody chose it.
    StandardLook(Theme),
    /// A look of the person's own: the text of its file, or `None` to take it away. A board that wears it then takes it off.
    /// `wear` is the board's theme from now on, if that is to be another one as well.
    Look {
        name: TileName,
        text: Option<String>,
        wear: Option<Box<Theme>>,
    },
    /// A tile from elsewhere, as a copy.
    Take(Take),
    /// Takes a tile away, with its files. What it holds is kept for a while. Only on the hub: in a workspace its builder does.
    Remove(TileName),
    /// Back to an earlier state, of the whole board or of one tile.
    Restore {
        state: String,
        tile: Option<TileName>,
    },
}

/// A copy of a tile from elsewhere. Whoever takes it has judged its files.
#[derive(Clone, Debug)]
pub struct Take {
    /// Under this the pages hear how it went. They may know it before the copy is asked for.
    pub id: String,
    pub origin: Origin,
    pub version: u32,
    /// What a person knows it as.
    pub title: String,
    /// What it is to be called. It gets a number when there is such a tile, or something that one held.
    pub name: TileName,
    /// On the hub, which runs nothing, its page and its description alone.
    pub files: Vec<File>,
    /// Whether it is to stand on the board at once.
    pub place: bool,
    /// The project that it uses. Only a workspace can have one.
    pub project: Option<Needed>,
    /// What its person would have their assistant do with it.
    pub playbook: Option<Instructions>,
}

impl Take {
    /// What the pages know of it.
    pub(crate) fn names(&self) -> Value {
        json!({ "entry": self.origin.reference() })
    }
}

impl Edit {
    /// As a workspace is asked for it, which is woken for what a person does on their board. `kept` are the names that a new tile is not to have.
    pub(crate) fn trigger(&self, kept: &[String]) -> Answer<Trigger> {
        let edit = |edit: BoardEdit, names: Value| Trigger::new(edit).for_pages(names).wakes(Why::Edit);
        Ok(match self {
            Self::Layout(layout) => edit(BoardEdit::Layout(json!({ "pinned": layout })), json!({ "edit": "layout" })),
            Self::Page(order) => edit(BoardEdit::Page(order.as_ref().map_or(Value::Null, |order| json!({ "pinned": order }))), json!({ "edit": "page" })),
            Self::Theme(theme) | Self::StandardLook(theme) => edit(BoardEdit::Theme(written(theme)), json!({ "edit": "theme" })),
            Self::Look { name, text, wear } => {
                let look = triggers::Look { name: name.clone(), text: text.clone(), wear: wear.as_ref().map(|theme| written(theme)) };
                edit(BoardEdit::Look(look), json!({ "edit": "look", "look": name }))
            }
            Self::Take(take) => {
                let Take { id, origin, version, title, name, files, place, project, playbook } = take.clone();
                let entry = origin.reference().to_owned();
                let asked = LibraryTake { entry, version, title, name, avoid: kept.iter().cloned().collect(), files, project, place, playbook };
                Trigger::new(asked).known_as(&id).for_pages(take.names())
            }
            Self::Restore { state, tile } => {
                let restore = Trigger::new(Restore { sha: state.clone(), widget: tile.clone() }).wakes(Why::Restore);
                match tile {
                    None => restore.for_pages(json!({ "sha": state })),
                    Some(tile) => restore.for_pages(json!({ "sha": state, "widget": tile })),
                }
            }
            Self::Remove(_) => return Err(in_a_workspace()),
        })
    }
}

/// A theme as a runner takes it.
fn written(theme: &Theme) -> Map<String, Value> {
    if let Value::Object(theme) = json!(theme) { theme } else { Map::new() }
}

/// A change that the hub is to make itself.
pub(crate) struct Plan {
    /// Under this the pages hear how it went.
    pub id: String,
    pub kind: Kind,
    pub names: Names,
    /// As the history has it, in the words of a commit.
    pub message: String,
    /// The tile that comes with it, if one does.
    pub brings: Option<Brings>,
    does: Box<Does>,
}

/// Makes the change, and gives what the person has to know of it.
type Does = dyn Fn(&mut Texts) -> Result<Vec<Sentence>, NotMade> + Send + Sync;

/// Why a change is not made.
pub(crate) enum NotMade {
    /// The person is told how it went, as they are of a workspace.
    Failed(Sentence),
    Refused(Refusal),
}

impl From<Sentence> for NotMade {
    fn from(why: Sentence) -> Self {
        Self::Failed(why)
    }
}

impl From<Refusal> for NotMade {
    fn from(why: Refusal) -> Self {
        Self::Refused(why)
    }
}

#[derive(Clone)]
pub(crate) struct Brings {
    pub tile: TileName,
    /// Where a copy came from, with its files as they are now.
    pub taken: Option<(Origin, TileTexts)>,
}

impl Plan {
    fn new(kind: Kind, names: Names, message: impl Into<String>, does: impl Fn(&mut Texts) -> Result<Vec<Sentence>, NotMade> + Send + Sync + 'static) -> Self {
        Self { id: random_id(), kind, names, message: message.into(), brings: None, does: Box::new(does) }
    }

    /// The first board of an account, which has nothing on it yet.
    pub fn first() -> Self {
        Self::new(Kind::BoardEdit, Names::edit(Part::Layout), "Initial board", |_| Ok(Vec::new()))
    }

    pub fn layout(layout: Vec<Entry>, unseen: Vec<TileName>) -> Self {
        Self::new(Kind::BoardEdit, Names::edit(Part::Layout), "Rearrange the board", move |texts| {
            let tiles = texts.tiles();
            let unseen = |name: &str| unseen.iter().any(|tile| **tile == *name);
            let merged = texts.arrange(|board| board.put_layout(layout.clone(), |tile| tiles.contains(tile), unseen)).map_err(not_changed)?;
            let kept = (!merged.kept.is_empty()).then(|| say!("hubboard.kept", widgets = quoted(&merged.kept)));
            Ok(kept.into_iter().chain(left_out(&merged.dropped)).collect())
        })
    }

    pub fn page(order: Option<Vec<Tile>>) -> Self {
        Self::new(Kind::BoardEdit, Names::edit(Part::Page), "Rearrange the page", move |texts| {
            let tiles = texts.tiles();
            let dropped = texts.arrange(|board| board.put_page(order.clone(), |tile| tiles.contains(tile))).map_err(not_changed)?;
            Ok(left_out(&dropped).into_iter().collect())
        })
    }

    pub fn theme(theme: Theme) -> Self {
        Self::new(Kind::BoardEdit, Names::edit(Part::Theme), "Change the look of the board", move |texts| {
            texts.dress(&theme);
            Ok(Vec::new())
        })
    }

    pub fn standard_look(theme: Theme) -> Self {
        Self { message: "The board gets the new standard look".to_owned(), ..Self::theme(theme) }
    }

    pub fn look(name: TileName, text: Option<String>, wear: Option<Box<Theme>>) -> Self {
        let message = format!("{} {}", if text.is_some() { "Write" } else { "Remove" }, Path::Look(name.clone()));
        let text: Option<Arc<str>> = text.map(Arc::from);
        Self::new(Kind::BoardEdit, Names { look: Some(name.clone()), ..Names::edit(Part::Look) }, message, move |texts| {
            texts.put_look(&name, text.clone());
            if let Some(theme) = &wear {
                texts.dress(theme);
            }
            if texts.looks() > LOOKS_MAX { Err(too_many_looks().into()) } else { Ok(Vec::new()) }
        })
    }

    /// `kept`: the tiles whose contents are kept, also those that left. A copy is not to begin with what another held.
    pub fn take(take: Take, texts: &Both<Texts>, kept: &[String]) -> Answer<Self> {
        let Take { id, origin, title, name, files, place, .. } = take;
        if texts.draft.tiles().len().max(texts.published.tiles().len()) >= TILES_MAX {
            return Err(too_large("too_many_widgets", format!("the board already has {TILES_MAX} tiles; remove one first")));
        }
        let is_free = |name: &TileName| !texts.draft.tiles().contains(name) && !texts.published.tiles().contains(name) && !kept.iter().any(|kept| **name == **kept);
        let tile = name.choices().find(is_free).ok_or_else(|| Refusal::conflict("name_taken", format!("there are already {} copies named \"{name}\"", name.choices().count())))?;
        let file = |path: &str| files.iter().find(|file| file.path == path).map(|file| Arc::from(file.content.as_str()));
        let copy = TileTexts { manifest: file("widget.json"), page: file("index.html") };
        let brings = Brings { tile: tile.clone(), taken: Some((origin.clone(), copy.clone())) };
        let (names, message) =
            (Names { entry: Some(origin.reference().to_owned()), widget: Some(tile.clone()), ..Names::default() }, format!("Add widgets/{tile}/ from the library"));
        let plan = Self::new(Kind::LibraryTake, names, message, move |texts| {
            texts.put(&tile, copy.clone());
            let is_placed = !place || texts.place(&tile)?;
            Ok(if is_placed { Vec::new() } else { vec![say!("hubboard.unplaced", title = &*title)] })
        });
        Ok(Self { id, brings: Some(brings), ..plan })
    }

    pub fn remove(tile: TileName, texts: &Both<Texts>) -> Answer<Self> {
        if !texts.draft.tiles().contains(&tile) && !texts.published.tiles().contains(&tile) {
            return Err(Refusal::missing("unknown_widget", format!("there is no widget \"{tile}\" on the board")));
        }
        Ok(Self::new(Kind::BoardEdit, Names { widget: Some(tile.clone()), ..Names::edit(Part::Remove) }, format!("Remove widgets/{tile}/"), move |texts| {
            texts.put(&tile, TileTexts::default());
            // A file that is no board has nothing to take it off.
            _ = texts.arrange(|board| board.remove(&tile));
            Ok(Vec::new())
        }))
    }

    /// `files`: all of that state.
    pub fn restore(state: &State, files: BTreeMap<Path, Arc<str>>) -> Self {
        let whole = Texts::of(files);
        Self::new(Kind::Restore, Names { sha: Some(state.id.clone()), ..Names::default() }, format!("Restore the board from {}", moment(state)), move |texts| {
            *texts = whole.clone();
            Ok(Vec::new())
        })
    }

    /// `asked`: the state by which the person named it, which may be the one that removed the tile. `state` still had it.
    pub(crate) fn restore_tile(tile: TileName, asked: &State, state: &State, files: TileTexts) -> Self {
        let brings = Brings { tile: tile.clone(), taken: None };
        let (names, message) = (Names { sha: Some(asked.id.clone()), widget: Some(tile.clone()), ..Names::default() }, format!("Restore widgets/{tile}/ from {}", moment(state)));
        let plan = Self::new(Kind::Restore, names, message, move |texts| {
            let is_new = !texts.tiles().contains(&tile);
            texts.put(&tile, files.clone());
            let is_placed = !is_new || texts.place(&tile)?;
            Ok(if is_placed { Vec::new() } else { vec![say!("hubboard.back_unplaced", name = &*tile)] })
        });
        Self { brings: Some(brings), ..plan }
    }

    /// Makes the change in both views, each by itself: what is on the draft alone never gets into the published board so.
    /// Gives what the person has to know of it.
    pub fn make(&self, texts: &mut Both<Texts>) -> Result<Vec<Sentence>, NotMade> {
        let mut said = (self.does)(&mut texts.published)?;
        for more in (self.does)(&mut texts.draft)? {
            if !said.contains(&more) {
                said.push(more);
            }
        }
        Ok(said)
    }
}

/// How a change went that the hub made itself, as its pages are told it of a workspace too.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "BoardOutcome")]
pub(crate) struct Outcome {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: Kind,
    pub ok: bool,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message_said: Option<Said>,
    #[serde(flatten)]
    pub names: Names,
}

#[derive(Clone, Copy, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "kebab-case")]
#[schemars(inline)]
pub(crate) enum Kind {
    BoardEdit,
    LibraryTake,
    Restore,
}

/// What a change is about, for the pages to know what they hear of.
#[derive(Clone, Debug, Default, Serialize, JsonSchema)]
pub(crate) struct Names {
    #[serde(skip_serializing_if = "Option::is_none")]
    edit: Option<Part>,
    /// The person's own look that it was.
    #[serde(skip_serializing_if = "Option::is_none")]
    look: Option<TileName>,
    /// What was taken.
    #[serde(skip_serializing_if = "Option::is_none")]
    entry: Option<String>,
    /// The state that it went back to.
    #[serde(skip_serializing_if = "Option::is_none")]
    sha: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    widget: Option<TileName>,
}

/// What of a board was edited.
#[derive(Clone, Copy, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
enum Part {
    Layout,
    Page,
    Theme,
    Look,
    Remove,
}

impl Names {
    fn edit(edit: Part) -> Self {
        Self { edit: Some(edit), ..Self::default() }
    }
}

/// Only a builder takes the files of a tile out of a workspace.
pub(crate) fn in_a_workspace() -> Refusal {
    Refusal::conflict("workspace_board", "this board is its workspace's: its builder removes a widget's folder (the page takes a tile off the board)")
}

fn not_changed(why: NoBoard) -> Sentence {
    match why {
        NoBoard::NotJson(error) => say!("hubboard.unreadable", error = error),
        NoBoard::NotObject => say!("hubboard.not_object"),
    }
}

fn left_out(tiles: &[String]) -> Option<Sentence> {
    (!tiles.is_empty()).then(|| say!("hubboard.left_out", widgets = quoted(tiles)))
}

fn quoted(tiles: &[String]) -> String {
    tiles.iter().map(|tile| format!("\"{tile}\"")).collect::<Vec<_>>().join(", ")
}

/// `2026-11-25 14:03 UTC (0f3a9c1)`
fn moment(state: &State) -> String {
    let part = |from, to| state.at.get(from..to).unwrap_or_default();
    format!("{} {} UTC ({})", part(0, 10), part(11, 16), &state.id[..7])
}
