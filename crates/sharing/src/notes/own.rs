//! A person looks into what their assistants noted, corrects it, and shows some of it to others. Only they do, on their
//! page: no app, no run and no connector.
//!
//! The notes are files of the workspace, which is asked for them. The hub passes on what it answers and keeps nothing of it
//! but the copies that somebody is shown: no text and no file name goes into its database, a log or an address.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::sync::Arc;

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::Json;
use schemars::JsonSchema;
use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use tilee_chat::Writer;
use tilee_kit::typed::{Body, Done, get, post};
use tilee_kit::{Answer, Caller, Refusal, Routes, Who};
use tilee_rules::hash::Sha256;
use tilee_rules::json::{OrNull, said};
use tilee_rules::names::TileName;
use tilee_rules::notes::{self, Change, EntryId, FACT_MAX, FILE_BYTES_MAX, FactId, Far, NotePath, Outline, PageEntries, PageShown, PartShown};
use tilee_rules::triggers::{NotesChange, NotesEntries, NotesList, NotesPage};
use tilee_storage::{Named, Profile, WorkspaceMode};
use tilee_workspaces::{Trigger, Unanswered, Why};

use super::Asked;
use super::entry::Set;
use super::kept::{self, Reader, Reply};
use super::sight::{Beside, CannotShow, Choice, FACTS, PageGiven, Standing};
use crate::Sharing;

const BODY: usize = 16 * 1024;
/// A page's text goes up whole, and JSON may write a character of it in six.
const CHANGE: usize = 6 * FILE_BYTES_MAX + 16 * 1024;
const SHOW: usize = 64 * 1024;
/// To how many people one owner can show anything.
const PEOPLE: usize = 30;

pub(super) fn routes(sharing: &Arc<Sharing>) -> Routes {
    let this = || Arc::clone(sharing);
    Routes::new()
        .at("/api/notes/list", Who::PERSON, post(list).with_state(this()))
        .at("/api/notes/page", Who::PERSON, post(page).with_state(this()))
        .at("/api/notes/change", Who::PERSON, post(change).with_state(this()))
        .at("/api/notes/shown", Who::PERSON, get(shown).with_state(this()))
        .at("/api/notes/show", Who::PERSON, post(show).with_state(this()))
        .at("/api/notes/unshow", Who::PERSON, post(unshow).with_state(this()))
}

/// An answer of the workspace, whatever it says; what is none is nothing at all.
struct Given(notes::Answer);

impl<'de> Deserialize<'de> for Given {
    fn deserialize<D: Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
        notes::Answer::read(&Value::deserialize(from)?).map(Self).ok_or_else(|| D::Error::custom("no answer about notes"))
    }
}

/// What the page is told when the workspace did not do what it was asked.
fn refused(why: notes::Refusal) -> Refusal {
    use notes::Refusal::{Changed, Gone, Invalid, Kept, Limit, Unavailable, Working};
    match why {
        Working => Refusal::conflict("notes_working", "your assistant is working; try again when it has answered"),
        Changed => Refusal::conflict("notes_changed", "this note is another one now"),
        Gone => Refusal::missing("notes_gone", "this note is no longer there"),
        Invalid => Refusal::invalid("notes_invalid", "this cannot be written into the notes"),
        Limit => Refusal::new(StatusCode::PAYLOAD_TOO_LARGE, "notes_full", "this is more than the notes can hold"),
        Kept => Refusal::conflict("notes_kept", "some of it could not be deleted"),
        Unavailable => Refusal::new(StatusCode::BAD_GATEWAY, "notes_unavailable", "the notes cannot be read now"),
    }
}

/// A page as its owner gets it.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "NotePage")]
struct PageNow {
    /// None when it was deleted.
    page: Option<PageShown>,
    /// The runs that wrote its notes, by the marks that the notes have.
    runs: BTreeMap<String, Writer>,
    /// Who else sees any of it.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    readers: Vec<PageReader>,
}

/// Somebody who sees something of a page, and what.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "NoteReader")]
struct PageReader {
    #[serde(flatten)]
    named: Named,
    #[serde(flatten)]
    sees: Standing,
}

/// Those who see something of a page that is so now, each with what they still see in older words.
fn readers_of(readers: Vec<Reader>, set: &Set, page: &PageEntries) -> Vec<PageReader> {
    readers.into_iter().filter_map(|Reader { known, sight }| Some(PageReader { named: known.named, sees: sight.standing(set, page)? })).collect()
}

impl Sharing {
    /// Refuses whoever has no assistant with notes, and who asked too often just now.
    async fn may_look_into_notes(self: &Arc<Self>, caller: &Caller) -> Answer<()> {
        let (this, owner) = (Arc::clone(self), Arc::clone(&caller.account));
        let look = self.kit.look_at_all(move |everyone| {
            if everyone.account(&owner)?.is_none_or(|account| account.workspace_mode == WorkspaceMode::Hub) {
                return Err(Refusal::missing("no_notes", "a board on the hub has no assistant, and no notes of one"));
            }
            this.notes.asked.take(owner, everyone.now()).map_err(|wait| Refusal::too_many(wait, "asked often just now; try again in a minute"))
        });
        look.await
    }

    /// Asks the workspace, which is woken for it.
    async fn ask_notes(&self, owner: &str, trigger: Trigger) -> Answer<notes::Answer> {
        match self.workspaces.ask_for::<Given>(owner, trigger.wakes(Why::Notes)).await {
            Ok(Given(answer)) => Ok(answer),
            Err(Unanswered::Away) => Err(Refusal::conflict("workspace_offline", "your workspace is offline; start it to see what your assistant knows")),
            Err(why @ Unanswered::TooSlow) => Err(why.into()),
            Err(Unanswered::Unreadable | Unanswered::TooLarge) => Err(refused(notes::Refusal::Unavailable)),
        }
    }

    /// The pages on which these entries are now. `None` when the workspace is away or does not say it: then nothing is known
    /// of them, not even that they are gone.
    pub(super) async fn entries_now(&self, owner: &str, asked: &Asked) -> Option<Vec<PageEntries>> {
        if asked.entries.is_empty() || !self.workspaces.is_there(owner) {
            return None;
        }
        let trigger = Trigger::new(NotesEntries { set: asked.set.clone(), path: None, entries: Some(asked.entries.clone()) }).only_asks();
        match self.workspaces.ask_for(owner, trigger).await {
            Ok(Given(notes::Answer::Entries { pages })) => Some(pages),
            _ => None,
        }
    }

    /// A page with what the workspace cannot say of it: which runs wrote its notes, and what comes from a tile that others
    /// may change, which is theirs then.
    async fn page_now(&self, owner: &Arc<str>, page: Option<PageShown>, readers: Vec<PageReader>) -> Answer<PageNow> {
        let Some(mut page) = page else { return Ok(PageNow { page: None, runs: BTreeMap::new(), readers: Vec::new() }) };
        let theirs = self.edited_by_others(owner).await?;
        let mut marks = BTreeSet::new();
        page.entry.others = 0;
        for part in &mut page.parts {
            let PartShown::Fact { fact } = part else { continue };
            fact.other |= fact.source.as_ref().and_then(|source| source.tile()).is_some_and(|tile| theirs.contains(tile));
            page.entry.others += u32::from(fact.other);
            marks.extend(fact.run.clone());
        }
        let chat = self.chat.clone();
        let runs = if marks.is_empty() { BTreeMap::new() } else { self.kit.look(owner, move |own| chat.writers(own, &marks)).await? };
        Ok(PageNow { page: Some(page), runs, readers })
    }

    async fn edited_by_others(&self, owner: &Arc<str>) -> Answer<HashSet<String>> {
        let owner = Arc::clone(owner);
        Ok(self.kit.look_at_all(move |everyone| Ok(everyone.edited_by_others(&owner)?)).await?.into_iter().collect())
    }

    /// The answer when the workspace gave none to what was asked. A page that is another one by now comes with it.
    async fn no_notes(&self, owner: &Arc<str>, answer: notes::Answer) -> Answer<Refusal> {
        let notes::Answer::Refused(notes::Refused { error, page }) = answer else { return Ok(refused(notes::Refusal::Unavailable)) };
        let refusal = refused(error.code);
        let Some(page) = page else { return Ok(refusal) };
        let PageNow { page, runs, .. } = self.page_now(owner, Some(*page), Vec::new()).await?;
        Ok(refusal.beside("page", page).beside("runs", runs))
    }
}

/// Which set of notes: of the board, or of the chat of a tile or folder.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "NotesAsked")]
struct List {
    #[serde(deserialize_with = "said")]
    #[schemars(with = "OrNull<TileName>")]
    set: Set,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "NotesList")]
struct Listing {
    outline: OutlineNow,
}

/// One set of notes, with what the workspace cannot say of it.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "NotesOutline")]
struct OutlineNow {
    #[serde(flatten)]
    outline: Outline,
    /// The pages, by their files, of which somebody still sees older words.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    older: Vec<String>,
}

async fn list(State(this): State<Arc<Sharing>>, caller: Caller, sent: Body<List>) -> Answer<Json<Listing>> {
    this.may_look_into_notes(&caller).await?;
    let List { set } = sent.json(BODY).await?;
    let owner = &caller.account;
    let trigger = Trigger::new(NotesList { set: set.clone(), theirs: this.edited_by_others(owner).await? }).only_asks();
    let outline = match this.ask_notes(owner, trigger).await? {
        notes::Answer::Outline { outline } => outline,
        other => return Err(this.no_notes(owner, other).await?),
    };
    let mut older = Vec::new();
    let asked = this.shown_of(owner, &set).await?;
    if let Some(pages) = this.entries_now(owner, &asked).await {
        this.follow_notes(owner, asked, None, &pages).await?;
        let readers = this.readers(owner).await?;
        // The pages of which somebody still sees older words.
        let is_older = |page: &&PageEntries| readers.iter().filter_map(|reader| reader.sight.standing(&set, page)).any(|sees| sees.is_older());
        older = pages.iter().filter(is_older).map(|page| page.path.clone()).collect();
    }
    Ok(Json(Listing { outline: OutlineNow { outline, older } }))
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "NotePageAsked")]
struct OnePage {
    #[serde(deserialize_with = "said")]
    #[schemars(with = "OrNull<TileName>")]
    set: Set,
    path: NotePath,
}

async fn page(State(this): State<Arc<Sharing>>, caller: Caller, sent: Body<OnePage>) -> Answer<Json<PageNow>> {
    this.may_look_into_notes(&caller).await?;
    let OnePage { set, path } = sent.json(BODY).await?;
    let owner = &caller.account;
    let page = match this.ask_notes(owner, Trigger::new(NotesPage { set: set.clone(), path: path.to_string() }).only_asks()).await? {
        notes::Answer::Page { page, .. } => page,
        other => return Err(this.no_notes(owner, other).await?),
    };
    let now = this.entries_now(owner, &this.shown_of(owner, &set).await?).await.unwrap_or_default();
    let readers = this.page_readers(owner, &set, &path, &now).await?;
    Ok(Json(this.page_now(owner, page, readers).await?))
}

impl Sharing {
    /// Who else sees anything of the page at `path`, by the pages that the workspace has now.
    async fn page_readers(&self, owner: &str, set: &Set, path: &str, now: &[PageEntries]) -> Answer<Vec<PageReader>> {
        let Some(page) = now.iter().find(|page| page.path == path) else { return Ok(Vec::new()) };
        Ok(readers_of(self.readers(owner).await?, set, page))
    }

    /// Whether the person sees this note or page of somebody else.
    async fn sees_note(&self, person: &str, Far { owner, entry }: &Far) -> Answer<bool> {
        let Some(owner) = self.account_called(owner).await? else { return Ok(false) };
        Ok(matches!(self.shown_by(&owner, person).await?, Some((Reply::Yes, sight)) if sight.get(entry).is_some()))
    }
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "NoteChangeAsked")]
struct Changes {
    #[serde(deserialize_with = "said")]
    #[schemars(with = "OrNull<TileName>")]
    set: Set,
    change: Change,
}

async fn change(State(this): State<Arc<Sharing>>, caller: Caller, sent: Body<Changes>) -> Answer<Json<PageNow>> {
    this.may_look_into_notes(&caller).await?;
    let Changes { set, change } = sent.json(CHANGE).await?;
    let owner = &caller.account;
    if let Change::Link { to, .. } = &change
        && !this.sees_note(owner, to).await?
    {
        return Err(Refusal::missing("notes_gone", "nobody shows you this note"));
    }
    let shown = this.shown_of(owner, &set).await?;
    // It says what these are right before the change and right after it.
    let before_and_after = Some(&shown.entries).filter(|entries| !entries.is_empty()).cloned();
    let trigger = Trigger::new(NotesChange { set: set.clone(), change: change.clone(), shown: before_and_after });
    let (page, was, now) = match this.ask_notes(owner, trigger).await {
        Ok(notes::Answer::Page { page, was, now }) => (page, was.unwrap_or_default(), now.unwrap_or_default()),
        other => {
            // Some of it may have been done.
            this.look_after_notes(owner);
            return Err(match other {
                Ok(answer) => this.no_notes(owner, answer).await?,
                Err(refusal) => refusal,
            });
        }
    };
    if !shown.entries.is_empty() {
        this.follow_notes(owner, shown, Some(&was), &now).await?;
    }
    let readers = match &page {
        Some(page) => this.page_readers(owner, &set, &page.entry.path, &now).await?,
        None => Vec::new(),
    };
    Ok(Json(this.page_now(owner, page, readers).await?))
}

/// Whom the person shows notes to, and whom else they know, to choose from.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ShownNotes")]
struct ToOthers {
    shown: Vec<Shows>,
    known: Vec<Named>,
}

/// Somebody whom the person shows notes to, with the pages.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ShownToPerson")]
struct Shows {
    #[serde(flatten)]
    named: Named,
    pages: Vec<PageGiven>,
}

/// It needs no workspace: the hub knows all of this.
async fn shown(State(this): State<Arc<Sharing>>, caller: Caller) -> Answer<Json<ToOthers>> {
    let readers = this.readers(&caller.account).await?;
    let mut known = this.kit.look_at_all(move |everyone| Ok(everyone.known(&caller.account)?)).await?;
    known.retain(|person| !readers.iter().any(|reader| reader.known.named.handle == person.handle));
    let readers = readers.into_iter().filter(|reader| !reader.sight.is_empty());
    let shown = readers.map(|Reader { known, sight }| Shows { named: known.named, pages: sight.overview() }).collect();
    Ok(Json(ToOthers { shown, known }))
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "NotesToShow")]
struct Show {
    #[serde(deserialize_with = "said")]
    #[schemars(with = "OrNull<TileName>")]
    set: Set,
    path: NotePath,
    /// Of the file that the person had before them. Their yes is to these words and no others.
    sha: Sha256,
    person: String,
    facts: HashSet<FactId>,
    beside: Option<Beside>,
}

/// Who sees something of the page now.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "NoteReaders")]
struct Readers {
    readers: Vec<PageReader>,
}

async fn show(State(this): State<Arc<Sharing>>, caller: Caller, sent: Body<Show>) -> Answer<Json<Readers>> {
    this.may_look_into_notes(&caller).await?;
    let Show { set, path, sha, person, facts, beside } = sent.json(SHOW).await?;
    if facts.is_empty() && !beside.as_ref().is_some_and(|beside| beside.head) {
        return Err(Refusal::invalid("invalid_body", "nothing to show"));
    }
    let choice = Choice { facts, beside };
    let owner = &caller.account;
    let (sharing, me) = (Arc::clone(&this), Arc::clone(owner));
    let named = this.kit.look_at_all(move |everyone| {
        if !everyone.account(&me)?.is_some_and(|account| account.is_person()) {
            return Err(Refusal::conflict("people_only", "only a person shows their notes to somebody, not a page account"));
        }
        let named = [sharing.naming.read(everyone, &person)?];
        if named[0].id == *me {
            return Err(Refusal::invalid("own_notes", "you always see your own notes"));
        }
        sharing.naming.may_name(everyone, &me, &named)?;
        let [named] = named;
        // A page account is nobody here, as everywhere a person is named.
        everyone.account(&named.id)?.filter(Profile::is_person).ok_or_else(|| sharing.naming.nobody(everyone, &me, &named))
    });
    let person = named.await?;
    let page = match this.ask_notes(owner, Trigger::new(NotesEntries { set: set.clone(), path: Some(path.to_string()), entries: None }).only_asks()).await? {
        notes::Answer::Entries { pages } => pages.into_iter().find(|page| page.path == *path).ok_or_else(|| refused(notes::Refusal::Gone))?,
        other => return Err(this.no_notes(owner, other).await?),
    };
    if page.sha != sha {
        return Err(refused(notes::Refusal::Changed));
    }
    let (of, on, me) = (set.clone(), page.clone(), Arc::clone(owner));
    let shown = this.change_notes(&caller, owner, move |everyone, readers| {
        if kept::reply(everyone, &me, &person.id)? == Some(Reply::Never) {
            return Err(Refusal::conflict("not_wanted", "this person does not want to be shown notes by you"));
        }
        let people = readers.len();
        let reader = match readers.iter_mut().position(|reader| reader.known.id == person.id) {
            Some(at) => &mut readers[at],
            None if people >= PEOPLE => return Err(Refusal::conflict("too_many_readers", format!("you can show notes to at most {PEOPLE} people"))),
            None => {
                readers.push(Reader::new(person));
                &mut readers[people]
            }
        };
        reader.sight.show(&of, &on, &choice).map_err(|why| match why {
            CannotShow::Changed => refused(notes::Refusal::Changed),
            CannotShow::TooLong => Refusal::conflict("note_too_long", format!("a note that is shown has at most {FACT_MAX} characters")),
            CannotShow::TooMany => Refusal::conflict("too_many_shown", format!("you can show one person at most {FACTS} notes")),
        })?;
        kept::ask(everyone, &me, &reader.known.id)
    });
    shown.await?;
    let readers = readers_of(this.readers(owner).await?, &set, &page);
    Ok(Json(Readers { readers }))
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "NotesToHide")]
struct Unshow {
    person: String,
    /// A fact, or a page with all of its facts; everything when it is `null`.
    #[serde(deserialize_with = "said")]
    #[schemars(with = "OrNull<EntryId>")]
    entry: Option<EntryId>,
}

/// It needs no workspace, and is answered alike whoever is named.
async fn unshow(State(this): State<Arc<Sharing>>, caller: Caller, sent: Body<Unshow>) -> Answer<Json<Done>> {
    let Unshow { person, entry } = sent.json(BODY).await?;
    let sharing = Arc::clone(&this);
    let ended = this.change_notes(&caller, &caller.account, move |everyone, readers| {
        let person = sharing.naming.read(everyone, &person)?.id;
        if let Some(reader) = readers.iter_mut().find(|reader| reader.known.id == person) {
            reader.sight.end(|shown| entry.as_ref().is_none_or(|entry| shown.id == *entry || *shown.page == **entry));
        }
        Ok(())
    });
    ended.await?;
    Ok(Json(Done::IT_IS))
}
