//! Questions that an assistant or a routine writes for its person.
//!
//! One waits, seen by nobody else, until its person presses for it. That press goes through the same checks as a question
//! written by hand, and the change that it carries is the one that it was prepared with. No run ever sends anything.

use std::sync::Arc;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_boards::TileId;
use tilee_channels::{Answered, AskedBy};
use tilee_kit::{Answer, By, Caller, Everyone, Refusal, RunKind, Time, secrets};
use tilee_rules::Language;
use tilee_rules::names::TileName;

use super::about::{About, Askable, WhyNot, zone_of};
use super::asking::{Draft, is_enough};
use super::kept::{self, Written};
use super::shown::Carried;
use super::telegram;
use super::text::line;
use super::times::meant;
use super::{A_RUN, Done, Not, Presser, WAITING};
use crate::Sharing;
use crate::tells::{Again, Tells};

/// The most that are listed.
const LISTED: u32 = 300;

/// A question that was prepared, as its person sees it.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[schemars(rename = "PreparedAsk")]
pub(super) struct Prepared {
    pub(super) id: String,
    /// The tile as the person's board names it, and its title.
    #[serde(rename = "ref")]
    pub(super) address: String,
    pub(super) title: String,
    pub(super) text: String,
    pub(super) answers: Vec<String>,
    pub(super) need: u32,
    pub(super) until: Option<Time>,
    /// Everybody to whom it would go. The press leaves out who cannot be asked now.
    pub(super) people: Vec<Askable>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) change: Option<Carried>,
    pub(super) run: String,
    /// The title of the routine that prepared it, if it was one.
    pub(super) routine: Option<String>,
    pub(super) at: Time,
    /// The question that it became.
    pub(super) ask: Option<String>,
}

/// A question as a run sends it to have it prepared.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Wish {
    /// The tile by its name, or `@owner/name`.
    widget: String,
    text: String,
    /// Yes and no in the language of its person, when they are left out.
    answers: Option<Vec<String>>,
    to: To,
    need: Option<f64>,
    until: Option<String>,
    change: Option<Value>,
}

/// Whom a run means.
#[derive(Deserialize)]
#[serde(untagged, expecting = "to is a list of names or ids of the people to ask, or \"everyone\"")]
enum To {
    Everyone(Everybody),
    /// Each by their id or their name.
    These(Vec<String>),
}

#[derive(Deserialize)]
enum Everybody {
    #[serde(rename = "everyone")]
    Everyone,
}

impl To {
    /// The accounts of those who are meant.
    fn among(&self, askable: &[(String, Askable)]) -> Done<Vec<String>> {
        let Self::These(these) = self else { return Ok(askable.iter().filter(|(_, one)| one.not.is_none()).map(|(person, _)| person.clone()).collect()) };
        let plain = |name: &str| line(name, 200).map(|name| name.to_lowercase());
        let mut people = Vec::new();
        for who in these {
            let by_id: Vec<_> = askable.iter().filter(|(_, one)| one.id == who.strip_prefix('@').unwrap_or(who)).collect();
            let found = if by_id.is_empty() { askable.iter().filter(|(_, one)| plain(&one.name) == plain(who)).collect() } else { by_id };
            match found[..] {
                [] => return Err(Not::Known(who.clone())),
                [(_, one)] if one.not == Some(WhyNot::No) => return Err(Not::Askable(Some(who.clone()))),
                [(person, _)] if people.contains(person) => {}
                [(person, _)] => people.push(person.clone()),
                _ => return Err(Not::Clear(who.clone())),
            }
        }
        Ok(people)
    }
}

/// The tile of this address, as `person`'s board has it.
fn tile_at(everyone: &Everyone<'_>, person: &str, address: &str) -> Answer<Option<TileId>> {
    let (owner, name) = match address.strip_prefix('@').and_then(|address| address.split_once('/')) {
        Some((handle, name)) => match everyone.called(handle)? {
            Some(owner) => (owner.id, name),
            None => return Ok(None),
        },
        None => (person.to_owned(), address),
    };
    Ok(TileName::try_from(name).ok().map(|name| TileId { owner: owner.into(), name }))
}

/// A prepared question that its person does not want, or that nobody sent, goes. One that was sent stays the question that it
/// is.
pub(super) fn drop_written(everyone: &Everyone<'_>, written: &Written, tells: &mut Tells) -> Answer<bool> {
    if !kept::delete_written(everyone, &written.id)? {
        return Ok(false);
    }
    tell(written, tells);
    Ok(true)
}

fn tell(written: &Written, tells: &mut Tells) {
    tells.again(Again::Asks, [&written.asker]);
    // What an assistant prepares in a chat stands there, and what a routine does waits with what waits for the person.
    if written.routine.is_some() {
        tells.again(Again::Notices, [&written.asker]);
    }
}

impl Prepared {
    /// `None` when its person may not ask about the tile now.
    fn of(about: &About<'_>, written: &Written, language: Language) -> Answer<Option<Self>> {
        if !about.may_ask(&written.asker)? {
            return Ok(None);
        }
        let to = written.people(about.everyone)?;
        let words = written.words.clone();
        Ok(Some(Self {
            id: written.id.clone(),
            address: about.address_for(&written.asker)?,
            title: about.title(language).to_owned(),
            text: words.text,
            answers: words.answers,
            need: words.need,
            until: written.until,
            people: about.askable_by(&written.asker)?.into_iter().filter(|(person, _)| to.contains(person)).map(|(_, one)| one).collect(),
            change: written.change.as_ref().map(|change| Carried::of(change, about.owner, about.tile)),
            run: written.run.clone(),
            routine: written.routine.clone(),
            at: written.at,
            ask: written.sent.clone(),
        }))
    }
}

impl Sharing {
    /// Keeps a question that a run wrote, for its person to send or not. It is checked as one that is sent, so that its
    /// button works, and goes to nobody. One that asks the same about the same tile and still waits is replaced, so that a
    /// routine never piles them up.
    pub(super) async fn prepare(self: &Arc<Self>, caller: &Caller, wish: Wish) -> Answer<Done<Prepared>> {
        let By::Run(run) = &caller.by else { return Err(Refusal::impossible("a question is prepared without a run")) };
        let (run, routine) = match &run.kind {
            RunKind::Routine(routine) => (run.id.to_string(), Some((routine.to_string(), self.day.routine_title(&caller.account, routine).await?.unwrap_or_default()))),
            _ => (run.id.to_string(), None),
        };
        let (person, address) = (caller.account.to_string(), wish.widget.clone());
        let Some(tile) = self.kit.look_at_all(move |everyone| tile_at(everyone, &person, &address)).await? else { return Ok(Err(Not::Found)) };
        let contents = if wish.change.is_some() { self.contents(&tile).await? } else { None };
        let (asker, owner) = (caller.account.to_string(), Arc::clone(&tile.owner));
        let prepared = self.write(caller, &owner, move |everyone, board, tells| {
            let about = About { everyone, owner: &tile.owner, board, tile: &tile.name };
            if !about.has(&asker)? {
                return Ok(Err(Not::Found));
            }
            if !about.may_ask(&asker)? {
                return Ok(Err(Not::MayAsk));
            }
            let language = everyone.language(&asker)?;
            let until = match &wish.until {
                Some(until) => Some(done!(meant(until, &zone_of(everyone, &asker)?).ok_or(Not::Until))),
                None => None,
            };
            let yes_or_no = || if language == Language::De { ["Ja", "Nein"] } else { ["Yes", "No"] }.map(str::to_owned).into();
            let draft = Draft { text: wish.text, answers: wish.answers.unwrap_or_else(yes_or_no), need: wish.need.unwrap_or(1.0), until, change: wish.change };
            let words = done!(draft.words(everyone.now()));
            let people = done!(wish.to.among(&about.askable_by(&asker)?));
            done!(is_enough(people.len(), words.need));
            let change = done!(draft.agreed(&about, contents.as_ref())?).map(|agreed| agreed.change);
            let (routine, title) = routine.unzip();
            let id = format!("pa_{}", secrets::random::<12>());
            let written = Written { id, asker, owner: tile.owner.to_string(), tile: tile.name.clone(), words, until, change, run, routine: title, at: everyone.now(), sent: None };
            let same = kept::unsent_like(everyone, &written)?;
            let (of_run, waiting) = kept::written_besides(everyone, &written.asker, &written.run, same.as_deref())?;
            if of_run >= A_RUN || waiting >= WAITING {
                return Ok(Err(Not::TooManyPrepared));
            }
            if let Some(same) = same {
                kept::delete_written(everyone, &same)?;
            }
            written.insert(everyone, routine.as_deref(), &people)?;
            tell(&written, tells);
            Ok(Prepared::of(&about, &written, language)?.ok_or(Not::Found))
        });
        let mut prepared = done!(prepared.await?);
        self.name_items(prepared.change.iter_mut()).await?;
        Ok(Ok(prepared))
    }

    /// What was prepared for the person, the newest first.
    pub(super) async fn all_prepared(self: &Arc<Self>, person: &str) -> Answer<Vec<Prepared>> {
        self.find_prepared(person, |everyone, person| kept::written_for(everyone, person, LISTED)).await
    }

    /// One of them.
    pub(super) async fn prepared(self: &Arc<Self>, person: &str, id: &str) -> Answer<Option<Prepared>> {
        let id = id.to_owned();
        let found = self.find_prepared(person, move |everyone, person| Ok(kept::written(everyone, &id)?.into_iter().filter(|one| one.asker == person).collect()));
        Ok(found.await?.pop())
    }

    /// What routines prepared and the person has neither sent nor dropped. One whose time is over waits no more.
    pub(super) async fn prepared_by_routines(self: &Arc<Self>, person: &str) -> Answer<Vec<Prepared>> {
        let found = self.find_prepared(person, |everyone, person| {
            let mut found = kept::written_for(everyone, person, LISTED)?;
            found.retain(|one| one.sent.is_none() && one.routine.is_some() && one.until.is_none_or(|until| until > everyone.now()));
            Ok(found)
        });
        found.await
    }

    async fn find_prepared(self: &Arc<Self>, person: &str, which: impl FnOnce(&Everyone<'_>, &str) -> Answer<Vec<Written>> + Send + 'static) -> Answer<Vec<Prepared>> {
        let (whose, person) = (person.to_owned(), person.to_owned());
        let found = self.kit.look_at_all(move |everyone| which(everyone, &whose)).await?;
        let boards = self.all_published(found.iter().map(|one| one.owner.clone())).await?;
        let seen = self.kit.look_at_all(move |everyone| {
            let language = everyone.language(&person)?;
            let mut prepared = Vec::new();
            for one in &found {
                let Some(board) = boards.get(&one.owner) else { continue };
                prepared.extend(Prepared::of(&About { everyone, owner: &one.owner, board, tile: &one.tile }, one, language)?);
            }
            Ok(prepared)
        });
        let mut prepared = seen.await?;
        self.name_items(prepared.iter_mut().filter_map(|one| one.change.as_mut())).await?;
        Ok(prepared)
    }

    /// Puts what a run prepared and what still waits into its person's chat in Telegram, to be sent off from there. For a
    /// run of whose end they hear there: it then stands after what the run said.
    pub(super) async fn puts_in_telegram(&self, person: Arc<str>, run: String) -> Answer<()> {
        let channels = self.channels.clone();
        let put = self.kit.change_all(move |everyone| {
            for question in kept::unsent_of_run(everyone, &person, &run)? {
                channels.ask(everyone, &person, &question, AskedBy::TheirAssistant)?;
            }
            Ok(())
        });
        put.await
    }

    /// Sends a prepared question because its person pressed for it, to those whom they saw it would go to, by the ids that the
    /// page has of them; to everybody who can be asked now, when nobody is named. Pressed twice, it is sent once.
    pub(super) async fn send_prepared(self: &Arc<Self>, by: &Presser, id: &str, people: Option<Vec<String>>) -> Answer<Done<String>> {
        let not = match self.send_as_shown(by, id, people).await? {
            Ok(sent) => return Ok(Ok(sent)),
            Err(not) => not,
        };
        // Of two presses at once the second one finds it sent, wherever that stops it.
        let (person, id) = (by.person.to_string(), id.to_owned());
        let sent = self.kit.look_at_all(move |everyone| Ok(kept::written(everyone, &id)?.filter(|one| one.asker == person).and_then(|one| one.sent)));
        Ok(sent.await?.ok_or(not))
    }

    async fn send_as_shown(self: &Arc<Self>, by: &Presser, id: &str, people: Option<Vec<String>>) -> Answer<Done<String>> {
        let Some(prepared) = self.prepared(&by.person, id).await? else { return Ok(Err(Not::Found)) };
        if let Some(sent) = prepared.ask {
            return Ok(Ok(sent));
        }
        let people = people.unwrap_or_else(|| prepared.people.iter().filter(|one| one.not.is_none()).map(|one| one.id.clone()).collect());
        if people.iter().any(|id| !prepared.people.iter().any(|one| one.id == *id)) {
            return Ok(Err(Not::Askable(None)));
        }
        let (person, address) = (by.person.to_string(), prepared.address);
        let Some(tile) = self.kit.look_at_all(move |everyone| tile_at(everyone, &person, &address)).await? else { return Ok(Err(Not::Found)) };
        let draft = Draft { text: prepared.text, answers: prepared.answers, need: prepared.need.into(), until: prepared.until, change: None };
        self.send(by, tile, draft, people, Some(id.to_owned())).await
    }

    /// The person does not want it.
    pub(super) async fn drop_prepared(self: &Arc<Self>, by: &Presser, id: &str) -> Answer<Done<()>> {
        let (person, id) = (by.person.to_string(), id.to_owned());
        let dropped = self.write(by.by.clone(), &by.person, move |everyone, _, tells| {
            let written = kept::written(everyone, &id)?.filter(|one| one.asker == person);
            let is_dropped = written.map(|one| drop_written(everyone, &one, tells)).transpose()?.unwrap_or_default();
            Ok(is_dropped.then_some(()).ok_or(Not::Found))
        });
        dropped.await
    }

    /// A press on a prepared question in its person's chat, and what the message says after it.
    pub(super) async fn pressed_prepared(self: &Arc<Self>, by: &Presser, id: &str, send: bool, language: Language) -> Answer<Answered> {
        let (person, id_there) = (by.person.to_string(), id.to_owned());
        let written = self.kit.look_at_all(move |everyone| Ok(kept::written(everyone, &id_there)?.filter(|one| one.asker == person)));
        let Some(Written { words, sent, .. }) = written.await? else { return Ok(telegram::gone(language)) };
        let shows = |message| Ok(Answered { said: String::new(), now: Some(message) });
        if !send && sent.is_none() {
            return match self.drop_prepared(by, id).await? {
                Ok(()) => shows(telegram::dropped(&words.text, language)),
                Err(_) => Ok(telegram::gone(language)),
            };
        }
        let question = match self.send_prepared(by, id, None).await? {
            Ok(question) => question,
            Err(Not::Found) => return Ok(telegram::gone(language)),
            Err(not) => return Ok(Answered { said: telegram::not_sent(not == Not::Until, language).to_owned(), now: None }),
        };
        let asked = self.question(&by.person, &question).await?.and_then(|ask| ask.people).unwrap_or_default();
        shows(telegram::sent(&words.text, &asked.into_iter().map(|one| one.name).collect::<Vec<_>>(), language))
    }
}
