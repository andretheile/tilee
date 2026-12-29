//! A board that is shown, to which every area adds what it knows of it.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use futures_util::future::BoxFuture;
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::{Map, Value};
use tilee_kit::live::Stream;
use tilee_kit::typed::Form;
use tilee_kit::{Answer, Caller};
use tilee_rules::board::Board as Layout;
use tilee_rules::manifest::{Kind, Manifest};
use tilee_rules::names::TileName;
use tilee_rules::problems::{Problem, Problems};

use crate::board::Board;
use crate::routes::Page;
use crate::{Address, Boards, TileId, View, withheld};

/// What an area adds to a board that is shown, and to the live connection of its pages: a routine's next run, who else
/// may see a tile, what is wrong with a connector.
///
/// The parts are asked one after another, in the order in which they were added ([`crate::Boards::adds`]), and each sees
/// what those before it gave. An area that has something to say before another one and something after it has two parts.
pub trait Part: Send + Sync + 'static {
    /// Adds to what is answered for a board.
    fn adds<'a>(&'a self, shown: &'a mut Shown) -> BoxFuture<'a, Answer<()>> {
        _ = shown;
        Box::pin(async { Ok(()) })
    }

    /// Says for the page's types what [`Part::adds`] may add: each type of which it gives the fields to [`Fields::add`].
    fn says(&self, types: &mut Types<'_>) {
        _ = types;
    }

    /// Adds to the live connection of a page that was opened, such as what it hears besides, or what it is told at once
    /// ([`Stream::line`]).
    fn opens(&self, caller: &Caller, stream: Stream) -> Stream {
        _ = caller;
        stream
    }
}

/// A board while it is made ready to be shown.
pub struct Shown {
    pub caller: Caller,
    pub view: View,
    pub to: To,
    pub board: Arc<Board>,
    /// The other view of it.
    pub other: Arc<Board>,
    /// What stands on the board, as its page has it. Today adds its own to that.
    pub layout: Fields,
    /// The tiles that Today names, own ones and others' (`@owner/name`). They are on the board too.
    pub now: Vec<String>,
    /// What is said of each tile: the account's own by their names, and those of others as `@owner/name`.
    pub tiles: BTreeMap<String, Fields>,
    /// The hosts of other sites that tiles in either view show, as far as whoever has the tile allowed them. The browser
    /// lets the page have no other in a frame.
    pub frames: BTreeSet<String>,
    /// What is said of the board as a whole.
    pub answer: Fields,
    /// What is wrong besides what is wrong in its files.
    pub problems: Problems,
}

/// Who a board is shown to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum To {
    /// A page. It says when somebody comes to it anew.
    Page { visit: bool },
    /// The document in which a page is loaded, before it asks for anything: of all that is added, the frames count.
    Document,
    /// Whoever builds the board and wants to know what is wrong with it: of all that is added, the problems count.
    Builder,
}

/// The page's types of the answer for a board, to which the areas add.
pub struct Types<'a>(&'a mut Form);

impl Types<'_> {
    /// What is said of the board as a whole has the fields of `T`.
    pub fn answer_has<T: JsonSchema>(&mut self) {
        self.0.adds::<Page<'static>, T>();
    }

    /// It may have them.
    pub fn answer_may_have<T: JsonSchema>(&mut self) {
        self.0.adds_at_times::<Page<'static>, T>();
    }

    /// What stands on the board has them.
    pub fn layout_has<T: JsonSchema>(&mut self) {
        self.0.adds::<Layout, T>();
    }

    /// What is said of a tile may have them.
    pub fn tiles_may_have<T: JsonSchema>(&mut self) {
        self.0.adds_at_times::<OnBoard<'static>, T>();
    }
}

/// Fields of an answer in JSON.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Fields(Map<String, Value>);

/// A tile as a board shows it.
// The parts add theirs, whose types they alone know (`Part::says`).
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "WidgetInfo")]
pub(crate) struct OnBoard<'a> {
    manifest: &'a Manifest,
    /// Another one whenever the tile shows something else.
    revision: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    embed: Option<Frame<'a>>,
    /// Where the page has it from. Empty for one that the page draws itself, or that cannot be shown.
    url: String,
    /// Others have an earlier version until the person gives them this one.
    #[serde(skip_serializing_if = "Option::is_none")]
    withheld: Option<withheld::Told>,
}

/// How a tile shows another site.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "EmbedInfo")]
struct Frame<'a> {
    url: &'a str,
    host: String,
    /// Whether the account lets its page show that host.
    allowed: bool,
}

impl Fields {
    pub fn of(what: impl Serialize) -> Self {
        let mut fields = Self::default();
        fields.add(what);
        fields
    }

    /// Adds the fields of `what`, which can always be written as JSON. One that is there already gets another value where it
    /// stands. The page knows only those that [`Part::says`] says.
    pub fn add(&mut self, what: impl Serialize) {
        if let Ok(Value::Object(fields)) = serde_json::to_value(what) {
            self.0.extend(fields);
        }
    }

    #[must_use]
    pub fn get(&self, name: &str) -> Option<&Value> {
        self.0.get(name)
    }
}

impl Boards {
    /// The hosts that a page of this account may have in a frame.
    pub async fn frames(&self, caller: Caller) -> Answer<BTreeSet<String>> {
        Ok(self.show(caller, View::Draft, To::Document).await?.frames)
    }

    /// A board with what every part knows of it.
    pub(crate) async fn show(&self, caller: Caller, view: View, to: To) -> Answer<Shown> {
        let (board, other) = (self.board(&caller.account, view).await?, self.board(&caller.account, view.other()).await?);
        let frames = self.own_frames(&caller, [&board, &other]).await?;
        let tiles = if let To::Page { .. } = to {
            let account = Arc::clone(&caller.account);
            let withheld = self.0.kit.look_at_all(move |everyone| withheld::all(everyone, &account)).await?;
            let told = withheld.iter().map(|(tile, withheld)| (tile.clone(), withheld::Told::of(withheld, !board.has_same(&other, tile))));
            self.own_tiles(&caller, view, &board, &frames, told.collect())
        } else {
            BTreeMap::new()
        };
        let mut shown =
            Shown { layout: Fields::of(&board.layout), tiles, caller, view, to, board, other, now: Vec::new(), frames, answer: Fields::default(), problems: Problems::default() };
        for part in self.parts() {
            part.adds(&mut shown).await?;
        }
        debug_assert_eq!(self.not_said(&shown), Vec::<&str>::new(), "added to a board, but not said for the page's types");
        Ok(shown)
    }

    /// Says for the page's types all that the parts may add to a board.
    pub(crate) fn say(&self, form: &mut Form) {
        self.parts().iter().for_each(|part| part.says(&mut Types(form)));
    }

    /// The fields of a board of which the page's types say nothing.
    fn not_said<'a>(&self, shown: &'a Shown) -> Vec<&'a str> {
        let mut form = Form::default();
        self.say(&mut form);
        let (answer, layout, tile) = (form.fields_of::<Page<'_>>(), form.fields_of::<Layout>(), form.fields_of::<OnBoard<'_>>());
        let all = [(&shown.answer, &answer), (&shown.layout, &layout)].into_iter().chain(shown.tiles.values().map(|fields| (fields, &tile)));
        all.flat_map(|(fields, said)| fields.0.keys().map(String::as_str).filter(|name| !said.contains(*name))).collect()
    }

    /// The hosts of the account's own tiles that it allowed.
    async fn own_frames(&self, caller: &Caller, views: [&Arc<Board>; 2]) -> Answer<BTreeSet<String>> {
        let embeds = views.into_iter().flat_map(|board| board.tiles.values()).filter_map(|tile| tile.manifest.embed.as_ref());
        let mut hosts: BTreeSet<String> = embeds.map(|embed| embed.host()).collect();
        if hosts.is_empty() {
            return Ok(hosts);
        }
        let account = Arc::clone(&caller.account);
        let look = self.0.kit.look_at_all(move |everyone| {
            let mut allowed = BTreeSet::new();
            while let Some(host) = hosts.pop_first() {
                if everyone.allows_host(&account, &host)? {
                    allowed.insert(host);
                }
            }
            Ok(allowed)
        });
        look.await
    }

    fn own_tiles(&self, caller: &Caller, view: View, board: &Board, frames: &BTreeSet<String>, mut withheld: BTreeMap<TileName, withheld::Told>) -> BTreeMap<String, Fields> {
        let tiles = board.tiles.iter().map(|(name, tile)| {
            let (embed, url) = match (&tile.manifest.kind, &tile.manifest.embed) {
                (Kind::Embed, Some(embed)) => {
                    let host = embed.host();
                    let allowed = frames.contains(&host);
                    (Some(Frame { url: &embed.url, host, allowed }), if allowed { embed.url.clone() } else { String::new() })
                }
                // The page draws these itself.
                (Kind::Memory | Kind::Script, _) => (None, String::new()),
                _ => (None, self.address(Address::Own { tile: TileId { owner: Arc::clone(&caller.account), name: name.clone() }, view })),
            };
            (name.to_string(), Fields::of(OnBoard { manifest: &tile.manifest, revision: &tile.revision, embed, url, withheld: withheld.remove(name) }))
        });
        tiles.collect()
    }
}

impl Shown {
    /// What others see of the account's own tiles, whichever view is shown.
    #[must_use]
    pub fn published(&self) -> &Arc<Board> {
        if self.view == View::Published { &self.board } else { &self.other }
    }

    /// All that is wrong with the board, to be told once.
    pub(crate) fn wrong(&mut self) -> Vec<Problem> {
        self.board.problems.iter().cloned().chain(std::mem::take(&mut self.problems).list()).collect()
    }
}
