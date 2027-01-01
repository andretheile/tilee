//! Looks that everybody on this server may take for their board: those of the galleries that the hub follows, and those
//! that people share here ([`offers`]).
//!
//! Whoever takes one gets a file of their own, which says where it is from. It never changes by itself after that. What a
//! person shares is made of the values of their look, and of the words that they type for it, and never of its file.

mod offers;
mod routes;

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};

use axum::http::StatusCode;
use serde_json::{Value, json};
use tilee_boards::{Board, Boards, Changed, Edit, View};
use tilee_check::gallery::{After, Look, Worded, Words};
use tilee_kit::live::Event;
use tilee_kit::{Answer, Caller, Kit, Refusal, aside};
use tilee_rules::names::TileName;
use tilee_rules::snapshot::LOOKS_MAX;
use tilee_rules::theme::{OwnLook, Theme};

use crate::followed::{Kept, LooksChanged, StoredLook};
use crate::ids::{GalleryId, Id};
use crate::library::{Offers, Sources};
use crate::proposals::{GivesLook, Proposals, SharedLook, Thing, Told};

pub use offers::{LookOffer, LookOffers};
pub use routes::routes;

/// What a person says yes to when they share a look with this server, and which version of the text that is.
const CONSENT: (&str, &str) = (
    "1",
    "I share this look, the title and the description I wrote for it and my display name with the other users of this server. Others may copy and change it. I can take it \
     back later; those who already took it keep theirs.",
);

/// The event that says that the looks are others than before.
const CHANGED: &str = "gallery-looks";

pub struct Looks {
    kit: Arc<Kit>,
    boards: Boards,
    sources: Sources,
    /// None where nothing can be proposed to the product's gallery.
    proposals: Option<Arc<Proposals>>,
    /// Those that were read already, by the texts of their files. Their contrasts take a while to find.
    known: Mutex<Known>,
}

/// Looks by where they are from and by the texts of their files. One that is against the rules of now is none.
type Known = HashMap<(Id, String), Option<Arc<Look>>>;

/// A look that everybody may take.
pub struct Entry {
    pub id: Id,
    pub of: Of,
    pub look: Arc<Look>,
    pub taken: u32,
}

/// The same as it is stored.
enum Stored {
    Person(LookOffer),
    Gallery(StoredLook),
}

/// Where it is from.
pub enum Of {
    /// A gallery, and the host it is at. The product's own is at none.
    Gallery(GalleryId, Option<String>),
    /// This account shares it.
    Account(Arc<str>, Mine),
}

/// What only its owner is told of a look that they share.
pub struct Mine {
    owner: String,
    /// The look of their board that it was made of.
    name: TileName,
    at: String,
    is_removed: bool,
}

/// A look on somebody's board that was taken from here.
pub struct OnBoard {
    name: TileName,
    version: u32,
    changed: bool,
}

/// What a person asks for that takes a look.
pub struct Wanted {
    /// The version that they were shown.
    pub version: u32,
    /// The look of theirs that it is to replace, which was taken from the same one.
    pub replaces: Option<TileName>,
    /// Also when they changed that.
    pub overwrite: bool,
    /// Their board's theme from now on, as the page has it, whatever it says for the look's name.
    pub theme: Option<Value>,
}

/// A look that is on its way to a board.
pub struct Took {
    /// What it is called there.
    pub name: TileName,
    pub changed: Changed,
}

/// What a person shares.
pub struct Shares {
    /// The look of their board, by its name there.
    pub name: TileName,
    pub words: Worded<Words>,
    pub consent: String,
}

impl Looks {
    pub fn new(kit: &Arc<Kit>, boards: &Boards, sources: Sources, proposals: Option<Arc<Proposals>>) -> Arc<Self> {
        let live = kit.live.clone();
        kit.on(move |_: &LooksChanged| live.tell_everybody(&Event::changed(CHANGED)));
        Arc::new(Self { kit: Arc::clone(kit), boards: Boards::clone(boards), sources, proposals, known: Mutex::default() })
    }

    /// Reads all of these, except those that are not as they should be by the rules of now. `is_all`: whoever is not among
    /// them is gone.
    async fn read(self: &Arc<Self>, all: Vec<Stored>, is_all: bool) -> Answer<Vec<Entry>> {
        let this = Arc::clone(self);
        aside(move || {
            let mut known = Known::new();
            let mut entries = Vec::new();
            for stored in all {
                let (id, text) = match &stored {
                    Stored::Person(offer) => (offer.id(), &offer.text),
                    Stored::Gallery(look) => (look.id(), &look.text),
                };
                let key = (id.clone(), text.clone());
                let read = this.known.lock().unwrap_or_else(PoisonError::into_inner).get(&key).cloned();
                let look = read.unwrap_or_else(|| stored.read().map(Arc::new));
                known.insert(key, look.clone());
                entries.extend(look.map(|look| stored.entry(id, look, &this.sources)));
            }
            let mut before = this.known.lock().unwrap_or_else(PoisonError::into_inner);
            if is_all {
                *before = known
            } else {
                before.extend(known)
            }
            Ok(entries)
        })
        .await
    }

    /// All that everybody is shown, and what this account shares also when an administrator took it down: what people share
    /// first, the newest at the top, and then the looks of each gallery by name.
    async fn all(self: &Arc<Self>, account: &Arc<str>) -> Answer<Vec<Entry>> {
        let (account, sources) = (Arc::clone(account), self.sources.clone());
        let look = self.kit.look_at_all(move |everyone| {
            let offers = LookOffers::of(everyone).all()?.into_iter().filter(|offer| offer.is_shown || offer.account == account);
            let listed = Kept::of(everyone).shown_looks(&sources.followed, None)?;
            Ok(offers.map(Stored::Person).chain(listed.into_iter().map(Stored::Gallery)).collect())
        });
        self.read(look.await?, true).await
    }

    /// Everything that there is, whether anybody is shown it or not.
    async fn whatever_there_is(self: &Arc<Self>) -> Answer<Vec<Entry>> {
        let sources = self.sources.clone();
        let look = self.kit.look_at_all(move |everyone| {
            let listed = Kept::of(everyone).looks(&sources.followed, None)?;
            Ok(LookOffers::of(everyone).all()?.into_iter().map(Stored::Person).chain(listed.into_iter().map(Stored::Gallery)).collect())
        });
        self.read(look.await?, false).await
    }

    /// One that everybody is shown.
    async fn entry(self: &Arc<Self>, id: Id) -> Answer<Entry> {
        let sources = self.sources.clone();
        let look = self.kit.look_at_all(move |everyone| {
            Ok(match &id {
                Id::Look(gallery, name) => Kept::of(everyone).shown_looks(&sources.followed, Some((gallery, name)))?.pop().map(Stored::Gallery),
                Id::LookOffer(id) => LookOffers::of(everyone).one(id)?.filter(|offer| offer.is_shown).map(Stored::Person),
                _ => None,
            })
        });
        self.read(look.await?.into_iter().collect(), false).await?.pop().ok_or_else(unknown)
    }

    /// Puts a look on the person's board, among their own, and has the board wear it if they want that.
    pub async fn take(self: &Arc<Self>, caller: &Caller, id: Id, Wanted { version, replaces, overwrite, theme }: Wanted) -> Answer<Took> {
        let Entry { id, look, .. } = self.entry(id).await?;
        if look.version != version {
            return Err(Refusal::conflict("changed", format!("the look is at version {} now; show it again before it is taken", look.version)));
        }
        let board = self.boards.board(&caller.account, View::Draft).await?;
        let entry = id.to_string();
        let name = match replaces {
            Some(name) => {
                let there = board.looks.get(&name).and_then(OwnLook::taken).filter(|taken| taken.entry == entry);
                let there = there.ok_or_else(|| Refusal::missing("unknown_look", "there is no such look on the board that was taken from this one"))?;
                if there.changed && !overwrite {
                    return Err(Refusal::conflict("look_changed", "the person changed this look since they took it; ask them before it is replaced"));
                }
                name
            }
            None if board.looks.len() >= LOOKS_MAX => {
                return Err(Refusal::conflict("too_many_looks", format!("the board already has {LOOKS_MAX} looks of its own; remove one first")));
            }
            None => free_name(&look.name, &board)?,
        };
        let wear = match theme {
            None => None,
            Some(mut theme) => {
                if let Some(theme) = theme.as_object_mut() {
                    theme.insert("look".into(), name.to_string().into());
                }
                let theme = Theme::from_page(&theme, &board.looks.clone().with(name.clone(), look.own.clone()));
                Some(Box::new(theme.map_err(|why| Refusal::invalid("invalid_theme", why))?))
            }
        };
        let by = caller.clone();
        self.kit
            .change_all(move |everyone| {
                by.still(everyone)?;
                Offers::of(everyone).takes(&by.account)
            })
            .await?;
        let changed = self.boards.change(caller, Edit::Look { name: name.clone(), text: Some(look.own.file(&entry, version)), wear }).await?;
        let by = Arc::clone(&caller.account);
        let counted = self.kit.change_all(move |everyone| match &id {
            Id::Look(gallery, name) => Kept::of(everyone).look_was_taken(gallery, name),
            Id::LookOffer(id) => Ok(LookOffers::of(everyone).was_taken(id, &by)?),
            _ => Ok(()),
        });
        // The person has it, whether that is counted or not.
        if let Err(error) = counted.await {
            self.kit.log.warn("gallery.look-not-counted", &[("error", &error)]);
        }
        Ok(Took { name, changed })
    }

    /// Shares a look of the person's with everybody here, in the place of what they shared of it before.
    pub async fn share(self: &Arc<Self>, caller: &Caller, Shares { name, words, consent }: Shares) -> Answer<Id> {
        if consent != CONSENT.0 {
            let current = json!({ "version": CONSENT.0, "text": CONSENT.1 });
            return Err(Refusal::conflict("consent_outdated", "the consent text has changed; show the current one").beside("consent", current));
        }
        let board = self.boards.board(&caller.account, View::Draft).await?;
        let own = board.looks.get(&name).cloned().ok_or_else(|| Refusal::missing("unknown_look", "there is no such look on the board"))?;
        if own.has_css() {
            return Err(Refusal::conflict("look_has_css", "this look has CSS of the person's own, which is for their board alone; it can be shared once that is out of it"));
        }
        if own.taken().is_some_and(|taken| !taken.changed) {
            return Err(Refusal::conflict("look_taken", "this look is as it was taken; it can be shared once its colours or its forms are others"));
        }
        let all = self.whatever_there_is().await?;
        let values = own.values().sha256();
        let is_same = |entry: &&Entry| entry.look.own.values().sha256() == values;
        let is_theirs = |entry: &&Entry| matches!(&entry.of, Of::Account(account, mine) if *account == caller.account && mine.name == name);
        // Other words for what they share already are fine.
        if !all.iter().filter(is_theirs).any(|entry| is_same(&entry)) && all.iter().any(|entry| is_same(&entry)) {
            return Err(known());
        }
        // What is public already is named. Of a look that somebody shares here only what that was made from is.
        let taken_from = own.taken().and_then(|taken| all.iter().find(|entry| entry.id.to_string() == taken.entry));
        let made_from = taken_from.and_then(|Entry { of, look, .. }| match of {
            Of::Gallery(..) => Some(After { title: look.words.en.title.clone(), credit: look.credit.clone() }),
            Of::Account(..) => look.after.clone(),
        });
        let look = Look::new(&name, 1, None, made_from, words, own.values()).map_err(|problems| {
            let why = "something is wrong with what is written for the look; nobody can wave a fault through";
            Refusal::new(StatusCode::UNPROCESSABLE_ENTITY, "not_offerable", why).beside("problems", problems)
        })?;
        let by = caller.clone();
        let shared = self.kit.change_all(move |everyone| {
            by.still(everyone)?;
            let offers = LookOffers::of(everyone);
            offers.may_offer(&by.account, &name)?;
            Offers::of(everyone).offers(&by.account)?;
            Ok(offers.put(&by.account, &look, (by.person().unwrap_or(&by.account), CONSENT.0))?)
        });
        let id = shared.await?;
        self.kit.live.tell_everybody(&Event::changed(CHANGED));
        self.kit.happened("looks.shared", [("account", json!(*caller.account))]);
        Ok(Id::LookOffer(id))
    }

    /// Takes back what somebody shared.
    pub async fn withdraw(&self, caller: &Caller, id: Id) -> Answer<()> {
        let Id::LookOffer(id) = id else { return Err(unknown()) };
        let by = caller.clone();
        let withdraw = self.kit.change_all(move |everyone| {
            by.still(everyone)?;
            Ok(LookOffers::of(everyone).withdraw(&by.account, &id)?)
        });
        if !withdraw.await? {
            return Err(unknown());
        }
        self.kit.live.tell_everybody(&Event::changed(CHANGED));
        if let Some(proposals) = &self.proposals {
            // What was proposed of it waits no more.
            proposals.changed(Thing::Look, Some(&caller.account));
        }
        Ok(())
    }

    /// Proposes a look to the product's gallery that the person shares here.
    pub async fn propose(self: &Arc<Self>, caller: &Caller, id: Id, gives: GivesLook) -> Answer<Told> {
        let proposals = self.proposals()?;
        let (all, id) = (self.whatever_there_is().await?, id.to_string());
        let shared = all.iter().find_map(|entry| match &entry.of {
            Of::Account(account, mine) if entry.id.to_string() == id && *account == caller.account => Some((&entry.look, mine)),
            _ => None,
        });
        let (look, mine) = shared.ok_or_else(unknown)?;
        if mine.is_removed {
            return Err(Refusal::conflict("entry_removed", "an administrator removed this look; it cannot be shared with everyone"));
        }
        let values = look.own.values().sha256();
        if all.iter().any(|entry| matches!(&entry.of, Of::Gallery(gallery, _) if gallery.is_product()) && entry.look.own.values().sha256() == values) {
            return Err(known());
        }
        proposals.propose_look(caller, SharedLook { id, name: mine.name.clone(), look: Arc::clone(look) }, gives).await
    }

    /// Takes back what the person proposed, while it waits.
    pub async fn take_back(&self, caller: &Caller, id: Id) -> Answer<()> {
        let Id::LookOffer(id) = id else { return Err(unknown()) };
        let (account, one) = (Arc::clone(&caller.account), id.clone());
        let is_theirs = self.kit.look_at_all(move |everyone| Ok(LookOffers::of(everyone).one(&one)?.is_some_and(|offer| offer.account == account))).await?;
        if !is_theirs {
            return Err(unknown());
        }
        self.proposals()?.withdraw_look(caller, id).await
    }

    fn proposals(&self) -> Answer<&Arc<Proposals>> {
        self.proposals.as_ref().ok_or_else(|| Refusal::missing("not_found", "nothing can be proposed to a gallery from this server"))
    }

    /// The looks on a board that were taken from here, by what they were taken from.
    async fn on_board(&self, account: &Arc<str>) -> Answer<(HashMap<Id, Vec<OnBoard>>, Arc<Board>)> {
        let board = self.boards.board(account, View::Draft).await?;
        let mut all = HashMap::<_, Vec<_>>::new();
        for (name, look) in board.looks.iter() {
            if let Some((taken, id)) = look.taken().and_then(|taken| Some((taken, taken.entry.parse().ok()?))) {
                all.entry(id).or_default().push(OnBoard { name: name.clone(), version: taken.version, changed: taken.changed });
            }
        }
        Ok((all, board))
    }
}

impl Stored {
    fn read(&self) -> Option<Look> {
        match self {
            Self::Person(offer) => offer.read(),
            Self::Gallery(look) => look.read(),
        }
    }

    fn entry(self, id: Id, look: Arc<Look>, sources: &Sources) -> Entry {
        match self {
            Self::Person(LookOffer { account, owner, name, at, taken, removed, .. }) => {
                Entry { id, of: Of::Account(account, Mine { owner, name, at, is_removed: removed.is_some() }), look, taken }
            }
            Self::Gallery(StoredLook { gallery, taken, .. }) => {
                let host = sources.host(&gallery);
                Entry { id, of: Of::Gallery(gallery, host), look, taken }
            }
        }
    }
}

/// This name, or the next one with a number that the board does not have.
fn free_name(name: &str, board: &Board) -> Answer<TileName> {
    let taken = || Refusal::conflict("name_taken", format!("there are already too many looks named \"{name}\""));
    let name = TileName::try_from(name).map_err(|_| unknown())?;
    let mut choices = name.choices();
    choices.find(|name| !board.looks.has(name)).ok_or_else(taken)
}

fn known() -> Refusal {
    Refusal::conflict("look_known", "the gallery has a look with the very same colours and forms already")
}

fn unknown() -> Refusal {
    Refusal::missing("unknown_look", "there is no such look")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_shows_what_a_person_says_yes_to() {
        let cases: Value = serde_json::from_str(include_str!("../../../../docs/test-vectors/gallery.json")).unwrap();
        assert_eq!(cases["look"], json!({ "version": CONSENT.0, "text": CONSENT.1 }));
    }
}
