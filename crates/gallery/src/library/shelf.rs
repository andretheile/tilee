//! All that everybody on this server may take, in one list.
//!
//! What an entry says of itself is read once and stays in memory, as it never changes: a new version of an offer or of an
//! idea is another one. So a list that is made anew asks the database for little more than names and versions.

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tilee_check::ShownProject;
use tilee_check::gallery::Worded;
use tilee_kit::{Answer, Everyone, Kit};
use tilee_rules::names::TileName;
use tilee_rules::taken::Tile;
use tokio::sync::Mutex;
use tokio::time::Instant;

use super::Whole;
use super::entry::{Entry, Facts, Of, project_for_tile, shown_project};
use super::offers::{AboutStarter, Listed, Offers};
use crate::followed::{Followed, Kept, Kind, Shown};
use crate::ids::{GalleryId, Id};
use crate::starters::Starters;

/// For so long the list is taken as it was, unless the library heard of a change or an administrator's command made one. So
/// what else changes, such as somebody's name, is seen a moment later.
const FRESH: Duration = Duration::from_secs(1);
/// So many are read in one question, so that others get their turn between two of them.
const AT_ONCE: usize = 100;

/// The entries in the order in which they are listed: what people offer, the newest first, then the starters and the ideas.
#[derive(Default)]
pub struct Shelf {
    entries: Vec<Entry>,
    places: HashMap<Id, usize>,
    read: HashMap<Id, Read>,
}

/// All that the library has: the list as it is now, and each entry with its files.
pub struct Stock {
    kit: Arc<Kit>,
    pub sources: Sources,
    /// The list that was made last.
    latest: Mutex<Latest>,
    /// How often the library heard of a change.
    changes: AtomicU64,
}

#[derive(Default)]
struct Latest {
    shelf: Arc<Shelf>,
    /// When it was made, and after which changes: those that the library heard of, and those of other processes.
    made: Option<(Instant, (u64, i64))>,
}

/// Where the hub gets what nobody here offers.
#[derive(Clone)]
pub struct Sources {
    pub starters: Arc<Starters>,
    pub followed: Arc<[Followed]>,
    /// What this server calls the product.
    pub product: Arc<str>,
}

impl Sources {
    /// Where one of the galleries is, for people.
    pub fn host(&self, gallery: &GalleryId) -> Option<String> {
        self.followed.iter().find(|one| one.id == *gallery)?.host()
    }
}

impl Stock {
    pub fn new(kit: &Arc<Kit>, sources: Sources) -> Self {
        Self { kit: Arc::clone(kit), sources, latest: Mutex::default(), changes: AtomicU64::default() }
    }

    /// Whoever asks for the list from now on gets another one.
    pub fn changed(&self) {
        self.changes.fetch_add(1, Ordering::Release);
    }

    /// All that everybody may take.
    pub async fn shelf(&self) -> Answer<Arc<Shelf>> {
        // Whoever comes meanwhile waits for the same list.
        let mut latest = self.latest.lock().await;
        let changes = (self.changes.load(Ordering::Acquire), self.kit.look_at_all(|everyone| Ok(everyone.others_changed()?)).await?);
        let is_fresh = |(at, after): (Instant, _)| after == changes && at.elapsed() < FRESH;
        if !latest.made.is_some_and(is_fresh) {
            let made = (Instant::now(), changes);
            latest.shelf = Arc::new(Shelf::make(&self.kit, &self.sources, &latest.shelf).await?);
            latest.made = Some(made);
        }
        Ok(Arc::clone(&latest.shelf))
    }

    /// An entry with its files, while everybody may take it.
    pub async fn whole(&self, id: Id) -> Answer<Option<Whole>> {
        let sources = self.sources.clone();
        self.kit.look_at_all(move |everyone| Whole::of(everyone, &sources, &id)).await
    }
}

/// What was read of something, as it is in one state.
#[derive(Clone)]
struct Read {
    state: String,
    what: What,
}

#[derive(Clone)]
enum What {
    Offer(Arc<Facts>, Option<Arc<Worded<ShownProject>>>),
    Starter(Arc<Facts>),
    /// With the project of its gallery that it names.
    Idea(Arc<Facts>, Option<Id>),
    Project(Arc<Worded<ShownProject>>),
}

/// What there is now, by its name and its state alone.
struct Now {
    offers: Vec<Listed>,
    starters: HashMap<String, AboutStarter>,
    ideas: Vec<Shown>,
    projects: Vec<Shown>,
}

fn idea_id(gallery: &GalleryId, name: &str) -> Option<(Id, TileName)> {
    let name = TileName::try_from(name).ok()?;
    Some((Id::Idea(gallery.clone(), name.clone()), name))
}

fn project_id(gallery: &GalleryId, name: &str) -> Option<Id> {
    Some(Id::Project(gallery.clone(), name.try_into().ok()?))
}

/// Something that is not read yet.
enum Unread {
    Offer(Id, u32),
    Idea(Id, Shown),
    Project(Id, Shown),
}

impl Shelf {
    /// The list as it is now. What did not change is taken over from the list before.
    pub async fn make(kit: &Kit, sources: &Sources, before: &Self) -> Answer<Self> {
        let followed = Arc::clone(&sources.followed);
        let now = kit.look_at_all(move |everyone| Now::of(everyone, &followed)).await?;
        let mut read = HashMap::new();
        let mut unread = Vec::new();
        for one in now.all() {
            match before.read.get(one.id()).filter(|read| read.state == one.state()) {
                Some(known) => _ = read.insert(one.id().clone(), known.clone()),
                None => unread.push(one),
            }
        }
        while !unread.is_empty() {
            let some = unread.split_off(unread.len().saturating_sub(AT_ONCE));
            read.extend(kit.look_at_all(move |everyone| some.iter().filter_map(|one| one.read(everyone).transpose()).collect::<Answer<Vec<_>>>()).await?);
        }
        for starter in sources.starters.iter() {
            let id = Id::Starter(starter.name().clone());
            let read_now = || Read {
                // Its files alone say whether there is something new for a tile that was taken from it.
                state: Tile::of_folder(starter.files().iter().cloned()).hash().into(),
                what: What::Starter(Arc::new(Facts::of_starter(starter))),
            };
            let known = before.read.get(&id).cloned().unwrap_or_else(read_now);
            read.insert(id, known);
        }
        Ok(Self::of(now, read, sources))
    }

    fn of(now: Now, read: HashMap<Id, Read>, sources: &Sources) -> Self {
        let mut entries = Vec::new();
        for Listed { id, account, owner, tile, taken, .. } in now.offers {
            let id = Id::Offer(id);
            if let Some(What::Offer(facts, project)) = read.get(&id).map(|read| &read.what) {
                entries.push(Entry { id, name: tile, by: owner, taken, of: Of::Account(account), facts: Arc::clone(facts), project: project.clone() });
            }
        }
        entries.sort_by(|a, b| b.facts.offered_at.cmp(&a.facts.offered_at).then_with(|| a.id.cmp(&b.id)));
        for starter in sources.starters.iter() {
            let AboutStarter { taken, hidden } = now.starters.get(&**starter.name()).copied().unwrap_or_default();
            let (id, name) = (Id::Starter(starter.name().clone()), starter.name().clone());
            if !hidden && let Some(What::Starter(facts)) = read.get(&id).map(|read| &read.what) {
                entries.push(Entry { id, name, by: sources.product.to_string(), taken, of: Of::Product, facts: Arc::clone(facts), project: None });
            }
        }
        for Shown { gallery, name, taken, .. } in now.ideas {
            let Some((id, name)) = idea_id(&gallery, &name) else { continue };
            let Some(What::Idea(facts, runs)) = read.get(&id).map(|read| &read.what) else { continue };
            let project = match runs.as_ref().map(|project| read.get(project)) {
                None => None,
                Some(Some(Read { what: What::Project(project), .. })) => Some(Arc::clone(project)),
                // It is nothing without its project.
                Some(_) => continue,
            };
            let by = facts.credit.clone().unwrap_or_default();
            entries.push(Entry { id, name, by, taken, of: Of::Gallery(gallery.clone(), sources.host(&gallery)), facts: Arc::clone(facts), project });
        }
        let places = entries.iter().enumerate().map(|(place, entry)| (entry.id.clone(), place)).collect();
        Self { entries, places, read }
    }

    pub fn entries(&self) -> &[Entry] {
        &self.entries
    }

    pub fn get(&self, id: &Id) -> Option<&Entry> {
        self.places.get(id).map(|&place| &self.entries[place])
    }

    /// The hash of the files that a take of this starter writes now.
    pub(crate) fn starter_hash(&self, id: &Id) -> Option<&str> {
        self.get(id).filter(|entry| entry.of == Of::Product).map(|_| self.state(id))
    }

    /// Another one whenever the entry says or has something else.
    pub fn state(&self, id: &Id) -> &str {
        self.read.get(id).map(|read| &*read.state).unwrap_or_default()
    }
}

impl Now {
    fn of(everyone: &Everyone<'_>, followed: &[Followed]) -> Answer<Self> {
        let (offers, kept) = (Offers::of(everyone), Kept::of(everyone));
        Ok(Self { offers: offers.listed()?, starters: offers.starters()?, ideas: kept.shown(Kind::Idea, followed, None)?, projects: kept.shown(Kind::Project, followed, None)? })
    }

    fn all(&self) -> impl Iterator<Item = Unread> {
        let offers = self.offers.iter().map(|offer| Unread::Offer(Id::Offer(offer.id.clone()), offer.version));
        let ideas = self.ideas.iter().filter_map(|idea| Some(Unread::Idea(idea_id(&idea.gallery, &idea.name)?.0, idea.clone())));
        let projects = self.projects.iter().filter_map(|project| Some(Unread::Project(project_id(&project.gallery, &project.name)?, project.clone())));
        offers.chain(ideas).chain(projects)
    }
}

impl Unread {
    const fn id(&self) -> &Id {
        match self {
            Self::Offer(id, _) | Self::Idea(id, _) | Self::Project(id, _) => id,
        }
    }

    fn state(&self) -> String {
        match self {
            Self::Offer(_, version) => version.to_string(),
            Self::Idea(_, shown) | Self::Project(_, shown) => shown.digest.clone(),
        }
    }

    /// None when it is gone meanwhile, or another one.
    fn read(&self, everyone: &Everyone<'_>) -> Answer<Option<(Id, Read)>> {
        let kept = Kept::of(everyone);
        let what = match self {
            Self::Offer(Id::Offer(id), version) => Offers::of(everyone)
                .facts(id, *version)?
                .map(|(facts, project)| What::Offer(Arc::new(facts), project.map(|project| Arc::new(Worded { en: project.shown(), de: None })))),
            Self::Idea(_, shown) => kept.idea(shown)?.map(|idea| {
                let project = idea.project.as_deref().and_then(|name| project_id(&shown.gallery, name));
                What::Idea(Arc::new(Facts::of_idea(idea)), project)
            }),
            Self::Project(Id::Project(_, name), shown) => kept.project(shown)?.map(|project| What::Project(Arc::new(shown_project(&project_for_tile(name, &project))))),
            Self::Offer(..) | Self::Project(..) => None,
        };
        Ok(what.map(|what| (self.id().clone(), Read { state: self.state(), what })))
    }
}
