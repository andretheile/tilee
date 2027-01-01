//! The library: what the people of this server offer each other, the starters of the product, and the ideas of the
//! galleries that the hub follows. Everybody with an account is shown the same list and may take a tile of each entry.
//!
//! A person offers a copy of one of their tiles, which their builder prepared and the hub looked through ([`copies`]).

mod arriving;
mod changes;
mod copies;
mod entry;
mod given;
mod judge;
mod offers;
mod on_board;
mod previews;
mod routes;
mod search;
mod shelf;
mod takes;
mod updates;
mod visitors;

use std::collections::HashMap;
use std::sync::Arc;

use axum::http::StatusCode;
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::{Value, json};
use tilee_boards::{Boards, View};
use tilee_chat::{Chat, Idea};
use tilee_check::gallery::Worded;
use tilee_kit::limits::{Rate, Wait};
use tilee_kit::live::{Event, Topic};
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Answer, Deleted, Everyone, Kit, Refusal, Suspended};
use tilee_meaning::Meaning;
use tilee_rules::Language;
use tilee_rules::clock::Zone;
use tilee_rules::hash::Sha256;
use tilee_rules::names::TileName;
use tilee_rules::projects;
use tilee_rules::taken::{EXAMPLE, File, MANIFEST, PLAYBOOK, Tile, is_file};
use tilee_rules::triggers::Instructions;
use tilee_workbench::Workbench;
use tilee_workspaces::Workspaces;

use crate::On;
use crate::followed::{self, IdeasChanged, Kept, Kind, Stands};
use crate::ids::Id;
use crate::proposals::{Proposals, Proposed};
use entry::{Entry, Facts, Of, Shown, project_for_tile, shown_project};
use given::Gives;
use judge::Judge;
use on_board::{OnBoard, SaysNewer};
use search::Texts;
use shelf::{Shelf, Stock};
use takes::Takes;
use visitors::Visitors;

pub use entry::Reader;
pub use offers::{Offer, Offers};
pub use previews::{NotShown, Previewed, What, address};
pub use routes::{only_a_person, routes};
pub use shelf::Sources;

/// The event that says that an account's list of notices may be another one.
const NOTICES: &str = "notices";
/// So much of a hash names a state of a tile.
const SHORT: usize = 16;
/// A tile that takes so many of a board's twelve columns needs the same room where it stands open.
const WIDE: u64 = 8;

pub struct Library {
    kit: Arc<Kit>,
    workspaces: Workspaces,
    boards: Boards,
    chat: Chat,
    workbench: Arc<Workbench>,
    stock: Arc<Stock>,
    /// None where the hub has no service that knows what a text means.
    meaning: Option<Meaning>,
    /// None where nothing can be proposed to the product's gallery.
    pub proposals: Option<Arc<Proposals>>,
    judge: Judge,
    searches: Rate<Arc<str>>,
    pub takes: Takes,
    /// None where nobody can make an account by themself.
    visitors: Option<Visitors>,
}

/// What changed in the library.
enum Change {
    /// What this account offers under this id.
    Offer(Id, Arc<str>),
    Ideas,
    /// Something of an account that came or went as a whole.
    People,
}

/// An entry with all that belongs to it, as it is at this moment.
pub struct Whole {
    pub entry: Entry,
    /// Also what no take writes.
    files: Vec<File>,
    /// The project of packages that a tile taken from it runs.
    project: Option<Worded<tilee_check::Project>>,
    /// What it is made of in a gallery: its project, and the idea.
    of_gallery: Vec<(Kind, followed::Shown)>,
}

/// An entry with its files, as a page gets it.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "LibraryEntryFull")]
pub struct ShownWhole<'a> {
    #[serde(flatten)]
    entry: Shown<'a>,
    /// What a take writes into the tile's folder.
    files: Vec<&'a File>,
    /// The made-up data that it is shown with.
    example: Value,
    /// Open, it needs the width of a board.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    wide: bool,
    /// The hash of these files. Whoever takes the tile names it.
    hash: Sha256,
    /// What it would have the reader's assistant do, for them to agree to.
    #[serde(skip_serializing_if = "Option::is_none")]
    instructions: Option<Instructions>,
}

/// What whoever reads the library has to do with it.
struct Theirs {
    /// Their tiles by the entries that they are from.
    tiles: HashMap<Id, Vec<OnBoard>>,
    is_on_hub: bool,
    /// What became of proposing what they offer, by its id. None where nothing can be proposed.
    proposed: Option<HashMap<String, Proposed>>,
}

impl Whole {
    pub fn file(&self, name: &str) -> Option<&str> {
        self.files.iter().find(|file| file.path == name).map(|file| &*file.content)
    }

    /// Whether it needs the width of a board where it stands open: it says so, or takes most of one.
    fn is_wide(&self) -> bool {
        let tile = self.file(MANIFEST).and_then(|text| tilee_rules::json::parse(text).ok()).unwrap_or_default();
        tile["opens"] == "wide" || tile["size"]["w"].as_u64().is_some_and(|columns| columns >= WIDE)
    }

    /// What it would have the assistant of whoever takes it do, if that has one. Only what the product's own gallery has was
    /// looked at by its maintainers.
    fn instructions(&self) -> Option<Instructions> {
        let is_known = matches!(&self.entry.of, Of::Gallery(gallery, _) if gallery.is_product());
        self.file(PLAYBOOK).filter(|_| is_known).map(|text| Instructions { text: text.to_owned(), sha256: Sha256::of(text) })
    }

    /// The files that a take writes.
    fn taken(&self) -> Vec<&File> {
        self.files.iter().filter(|file| is_file(&file.path)).collect()
    }
}

impl Library {
    /// Whether visitors see it is for `REGISTRATION` to say, and whether it is searched by meaning for `EMBED_URL`.
    pub fn new(env: &Env, on: &On<'_>, sources: Sources, proposals: Option<Arc<Proposals>>) -> Result<Arc<Self>, Wrong> {
        let On { kit, net, channels, workspaces, boards, workbench, chat } = on;
        let stock = Arc::new(Stock::new(kit, sources));
        let meaning = Meaning::new(env, tilee_meaning::On { kit, net, boards }, Texts(Arc::clone(&stock)))?;
        let library = Arc::new(Self {
            kit: Arc::clone(kit),
            workspaces: Workspaces::clone(workspaces),
            boards: Boards::clone(boards),
            chat: Chat::clone(chat),
            workbench: Arc::clone(workbench),
            stock,
            meaning,
            proposals,
            judge: Judge::new(),
            searches: search::limit(),
            takes: Takes::default(),
            visitors: (env.get("REGISTRATION") == Some("open")).then(Visitors::default),
        });
        boards.adds(SaysNewer(Arc::downgrade(&library)));
        boards.adds(Gives(Arc::downgrade(&library)));
        let on = Arc::downgrade(&library);
        workspaces.keeps_awake(move |only, _| {
            let needs = on.upgrade().map(|library| library.takes.needs(only.as_ref())).unwrap_or_default();
            async { Ok(needs) }
        });
        let on = Arc::downgrade(&library);
        channels.lists(move |asker| {
            let library = on.upgrade();
            async move { if let Some(library) = library { library.notices(asker).await } else { Ok(Vec::new()) } }
        });
        let changed = |change: fn() -> Change| {
            let (on, work) = (Arc::downgrade(&library), kit.work.clone());
            move || {
                if let Some(library) = on.upgrade() {
                    work.begin(async move { library.changed(&change()).await });
                }
            }
        };
        let (ideas, suspended, deleted) = (changed(|| Change::Ideas), changed(|| Change::People), changed(|| Change::People));
        let followed = Arc::clone(&library.stock.sources.followed);
        chat.asks_ideas(move |everyone, idea| {
            let Ok(Id::Idea(gallery, name)) = idea.parse() else { return Ok(Idea::Gone) };
            Ok(match Kept::of(everyone).stands(&followed, &gallery, &name)? {
                Stands::Listed => Idea::Listed,
                Stands::Hidden => Idea::Hidden,
                Stands::Gone => Idea::Gone,
            })
        });
        workbench.projects().offered_by(|everyone, entry| Ok(Offers::of(everyone).offer(entry)?.map(|offer| offer.owner)));
        chat.asks_offered(|everyone, account, tile| Ok(Offers::of(everyone).is_offered(account, tile)?));
        let chat = Chat::clone(chat);
        kit.on(move |_: &IdeasChanged| {
            chat.ideas_changed();
            ideas();
        });
        kit.on(move |_: &Suspended| suspended());
        let on = Arc::downgrade(&library);
        kit.on(move |news: &Deleted| {
            if let Some(library) = on.upgrade() {
                library.judge.forget(&news.account);
            }
            deleted();
        });
        Ok(library)
    }

    /// An entry as a reader is shown it, with what of `theirs` belongs to it.
    fn show<'a>(&self, entry: &'a Entry, reader: &Reader, theirs: &mut Theirs) -> Shown<'a> {
        let proposed = match (&mut theirs.proposed, &entry.id) {
            (Some(all), Id::Offer(id)) if entry.is_from(&reader.account) => Some(all.remove(id).unwrap_or_default()),
            _ => None,
        };
        entry.shown(reader, self.preview(reader, entry), theirs.tiles.remove(&entry.id).unwrap_or_default(), proposed)
    }

    /// The same with its files.
    pub(crate) async fn show_whole<'a>(&self, whole: &'a Whole, reader: &Reader) -> Answer<ShownWhole<'a>> {
        let mut theirs = self.theirs(&reader.account, &*self.stock.shelf().await?).await?;
        let Whole { entry, files, .. } = whole;
        let example = self.example(whole, reader.language, &reader.zone);
        let is_read = reader.session.is_some() && !theirs.is_on_hub;
        Ok(ShownWhole {
            entry: self.show(entry, reader, &mut theirs),
            files: whole.taken(),
            example,
            wide: whole.is_wide(),
            hash: Tile::of_folder(files.iter().cloned()).hash(),
            instructions: whole.instructions().filter(|_| is_read),
        })
    }

    /// The made-up data that an entry is shown with.
    fn example(&self, Whole { entry, files, .. }: &Whole, language: Language, zone: &Zone) -> Value {
        let example = match &entry.id {
            Id::Starter(name) => self.stock.sources.starters.get(name).map(|starter| starter.example(language, self.kit.clock.now().0, zone)),
            _ => files.iter().find(|file| file.path == EXAMPLE).and_then(|file| tilee_rules::json::parse(&file.content).ok()),
        };
        example.unwrap_or_default()
    }

    /// What an account has to do with the entries.
    async fn theirs(&self, account: &Arc<str>, shelf: &Shelf) -> Answer<Theirs> {
        let board = self.boards.board(account, View::Draft).await?;
        let (boards, of) = (self.boards.clone(), Arc::clone(account));
        let about = self.kit.look_at_all(move |everyone| Ok((boards.is_on_hub(everyone, &of)?, everyone.language(&of)?)));
        let (is_on_hub, language) = about.await?;
        let proposed = match &self.proposals {
            Some(proposals) => Some(proposals.of_account(account).await?),
            None => None,
        };
        Ok(Theirs { tiles: shelf.on_board(&board, is_on_hub, language), is_on_hub, proposed })
    }

    pub async fn is_on_hub(&self, account: &Arc<str>) -> Answer<bool> {
        let (boards, account) = (self.boards.clone(), Arc::clone(account));
        self.kit.look_at_all(move |everyone| boards.is_on_hub(everyone, &account)).await
    }

    /// Tells every open page that the library is another one, and those whose list of notices may be another one that too.
    async fn changed(&self, change: &Change) {
        self.stock.changed();
        if let Some(meaning) = &self.meaning {
            meaning.library_changed();
        }
        let live = &self.kit.live;
        live.tell_everybody(&Event::changed("library"));
        for account in live.present() {
            if self.concerns(change, &account) {
                live.tell(&Topic::Account(account), &Event::changed(NOTICES));
            }
        }
        if !matches!(change, Change::Ideas) {
            // What was proposed of an offer that is withdrawn waits no more.
            live.tell(&Topic::Operators, &Event::changed(NOTICES));
        }
    }

    /// Whether a change may bring somebody a notice, or take one away. Their board is looked at only where it is in memory,
    /// as the change may concern everybody.
    fn concerns(&self, change: &Change, account: &str) -> bool {
        let Some(board) = self.boards.here(account, View::Draft) else { return true };
        let mut sources = board.tiles.values().filter_map(on_board::source).map(|(id, _)| id);
        match change {
            Change::Offer(id, owner) => **owner == *account || sources.any(|source| source == *id),
            Change::Ideas => sources.any(|source| matches!(source, Id::Idea(..))),
            Change::People => sources.any(|source| matches!(source, Id::Offer(_))),
        }
    }

    /// Tells the pages of an account that there is another copy of a tile, or none.
    fn tell_owner(&self, account: &Arc<str>, tile: &TileName) {
        let pages = Topic::Account(Arc::clone(account));
        self.kit.live.tell(&pages, &Event::new("offers", &json!({ "widget": tile })));
        self.kit.live.tell(&pages, &Event::changed(NOTICES));
    }
}

pub fn too_often(wait: Wait, why: String) -> Refusal {
    Refusal::new(StatusCode::TOO_MANY_REQUESTS, "rate_limited", why).retry_after(wait)
}

impl Whole {
    fn of(everyone: &Everyone<'_>, sources: &Sources, id: &Id) -> Answer<Option<Self>> {
        let offers = Offers::of(everyone);
        let one = |id: &Id, name: TileName, of, facts: Facts| Entry { id: id.clone(), name, by: String::new(), taken: 0, of, facts: Arc::new(facts), project: None };
        let shown = |project: &Option<_>| project.as_ref().map(|project| Arc::new(shown_project(project)));
        Ok(match id {
            Id::Offer(name) => offers.offer(name)?.filter(|offer| offer.is_shown).map(|offer| {
                let project = offer.project.map(|project| Worded { en: project, de: None });
                Self {
                    entry: Entry { by: offer.owner, taken: offer.taken, project: shown(&project), ..one(id, offer.tile, Of::Account(offer.account), offer.facts) },
                    files: offer.files,
                    project,
                    of_gallery: Vec::new(),
                }
            }),
            Id::Starter(name) => {
                let about = offers.starters()?.get(&**name).copied().unwrap_or_default();
                sources.starters.get(name).filter(|_| !about.hidden).map(|starter| Self {
                    entry: Entry { by: sources.product.to_string(), taken: about.taken, ..one(id, name.clone(), Of::Product, Facts::of_starter(starter)) },
                    files: starter.files().to_vec(),
                    project: None,
                    of_gallery: Vec::new(),
                })
            }
            Id::Idea(gallery, name) => {
                let kept = Kept::of(everyone);
                let Some(there) = kept.shown(Kind::Idea, &sources.followed, Some((gallery, name)))?.pop() else { return Ok(None) };
                let Some(idea) = kept.idea(&there)? else { return Ok(None) };
                let mut of_gallery = Vec::new();
                let project = match &idea.project {
                    None => None,
                    Some(name) => {
                        let Some(there) = kept.shown(Kind::Project, &sources.followed, Some((gallery, name)))?.pop() else { return Ok(None) };
                        let (Some(project), Ok(name)) = (kept.project(&there)?, projects::Name::try_from(&**name)) else { return Ok(None) };
                        of_gallery.push((Kind::Project, there));
                        Some(project_for_tile(&name, &project))
                    }
                };
                let files = idea.files_to_take();
                let facts = Facts::of_idea(idea);
                let by = facts.credit.clone().unwrap_or_default();
                let entry = Entry { by, taken: there.taken, project: shown(&project), ..one(id, name.clone(), Of::Gallery(gallery.clone(), sources.host(gallery)), facts) };
                of_gallery.push((Kind::Idea, there));
                Some(Self { entry, files, project, of_gallery })
            }
            Id::Project(..) | Id::Look(..) | Id::LookOffer(_) => None,
        })
    }
}
