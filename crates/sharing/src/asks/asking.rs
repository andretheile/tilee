//! Sending a question.

use std::collections::BTreeSet;
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use tilee_boards::TileId;
use tilee_kit::{Answer, Everyone, Time, secrets};
use tilee_rules::item_change::{ItemChange, Word};
use tilee_rules::telegram::links_in;

use super::about::{About, Askable, WhyNot, zone_of};
use super::kept::{self, Agreed, Question, Words, Written};
use super::settling::{end_due, is_over, tell_all};
use super::times::reminder;
use super::{ANSWER, ANSWERS, DAYS, DAYS_AHEAD, Done, EVERYBODY, Not, OPEN, PEOPLE, Presser, TEXT, text};
use crate::Sharing;
use crate::tells::{Again, Tells};

pub(super) const DAY: Duration = Duration::from_secs(24 * 60 * 60);

/// A question as somebody wrote it, before it is known whether it can be sent.
pub(super) struct Draft {
    pub text: String,
    pub answers: Vec<String>,
    pub need: f64,
    pub until: Option<Time>,
    pub change: Option<Value>,
}

impl Draft {
    /// Its words in the form in which they are kept.
    pub fn words(&self, now: Time) -> Done<Words> {
        let text = text::line(&self.text, TEXT).ok_or(Not::Text)?;
        let answers: Vec<_> = self.answers.iter().map(|answer| text::line(answer, ANSWER)).collect::<Option<_>>().ok_or(Not::Answers)?;
        let different: BTreeSet<_> = answers.iter().map(|answer| answer.to_lowercase()).collect();
        if !ANSWERS.contains(&answers.len()) || different.len() != answers.len() {
            return Err(Not::Answers);
        }
        // It reaches other people's phones, where an address in it would be a link that somebody else chose.
        if links_in(&text) || answers.iter().any(|answer| links_in(answer)) {
            return Err(Not::Link);
        }
        let need = (0..=PEOPLE as u32).find(|need| f64::from(*need) == self.need).ok_or(Not::Need)?;
        if self.until.is_some_and(|until| until <= now || until > now + DAY * DAYS_AHEAD) {
            return Err(Not::Until);
        }
        Ok(Words { text, answers, need })
    }

    /// The change that it carries, with what stands in its place in the tile now, which holds `contents`.
    pub fn agreed(&self, about: &About<'_>, contents: Option<&Value>) -> Answer<Done<Option<Agreed>>> {
        let Some(change) = &self.change else { return Ok(Ok(None)) };
        let Ok(change) = ItemChange::read(change, &[Word::Name, Word::Person, Word::Today]) else { return Ok(Err(Not::Change)) };
        if change.needs(Word::Person) && about.people()?.is_none() {
            return Ok(Err(Not::Change));
        }
        let place = contents.and_then(|contents| change.place(contents));
        Ok(place.map(|place| Some(Agreed { change, place })).ok_or(Not::Place))
    }
}

/// Whether so many people can settle a question that needs so many yes.
pub(super) fn is_enough(people: usize, need: u32) -> Done<()> {
    match people {
        0 => Err(Not::Anybody),
        n if n > PEOPLE => Err(Not::TooManyPeople),
        n if need != EVERYBODY && need as usize > n => Err(Not::Need),
        _ => Ok(()),
    }
}

/// The accounts of these people, whom the page knows by these ids.
fn chosen(askable: &[(String, Askable)], ids: &[String]) -> Done<Vec<String>> {
    let ids: BTreeSet<&String> = ids.iter().collect();
    let one = |id: &String| match askable.iter().find(|(_, one)| one.id == *id) {
        Some((_, Askable { not: Some(WhyNot::Today), .. })) => Err(Not::AskedEnough),
        Some((person, Askable { not: None, .. })) => Ok(person.clone()),
        _ => Err(Not::Askable(None)),
    };
    ids.into_iter().map(one).collect()
}

impl Sharing {
    /// Sends a question to those people whom the page knows by these ids, because `by` pressed for it, and answers with its
    /// id. `prepared`: the one that this is, or whose place it takes; its change is the one that it was prepared with.
    pub(super) async fn send(self: &Arc<Self>, by: &Presser, tile: TileId, draft: Draft, people: Vec<String>, prepared: Option<String>) -> Answer<Done<String>> {
        let contents = if draft.change.is_some() || prepared.is_some() { self.contents(&tile).await? } else { None };
        let asker = by.person.to_string();
        let owner = Arc::clone(&tile.owner);
        let send = self.write(by.by.clone(), &owner, move |everyone, board, tells| {
            let about = About { everyone, owner: &tile.owner, board, tile: &tile.name };
            if !about.has(&asker)? {
                return Ok(Err(Not::Found));
            }
            if !about.may_ask(&asker)? {
                return Ok(Err(Not::MayAsk));
            }
            let words = done!(draft.words(everyone.now()));
            let mut draft = draft;
            let written = match &prepared {
                None => None,
                Some(id) => {
                    let written = kept::written(everyone, id)?;
                    let Some(written) = written.filter(|one| one.asker == asker && one.sent.is_none() && *one.owner == *tile.owner && one.tile == tile.name) else {
                        return Ok(Err(Not::Found));
                    };
                    draft.change = written.change.as_ref().map(serde_json::to_value).transpose()?;
                    Some(written)
                }
            };
            let to = done!(chosen(&about.askable_by(&asker)?, &people).and_then(|to| is_enough(to.len(), words.need).map(|()| to)));
            let change = done!(draft.agreed(&about, contents.as_ref())?);
            end_due(everyone, tells)?;
            if kept::open_about(everyone, &tile.owner, &tile.name)? >= OPEN {
                return Ok(Err(Not::TooManyOpen));
            }
            if about.has_asked_enough(&asker)? {
                return Ok(Err(Not::TooManyADay));
            }
            let question = Question {
                id: format!("as_{}", secrets::random::<12>()),
                owner: tile.owner.to_string(),
                tile: tile.name.clone(),
                asker,
                words,
                asked_at: everyone.now(),
                until: draft.until.unwrap_or(everyone.now() + DAY * DAYS),
                timed: draft.until.is_some(),
                ended: None,
                gone: 0,
                change,
                entered: None,
            };
            keep(everyone, &question, &to, written.as_ref(), tells)?;
            Ok(Ok(question.id))
        });
        send.await
    }

    /// What a tile holds now.
    pub(super) async fn contents(&self, tile: &TileId) -> Answer<Option<Value>> {
        let held = self.boards.contents(tile, false).await?;
        Ok(held.data.map(|data| tilee_rules::json::parse(data.get())).transpose()?)
    }

    /// Asks those who have not answered once more, at most once a day.
    pub(super) async fn ask_again(self: &Arc<Self>, by: &Presser, question: &str) -> Answer<Done<()>> {
        let asker = by.person.to_string();
        let again = self.with_question(by, question, move |about, question, tells| {
            if question.asker != asker || !about.has(&asker)? {
                return Ok(Err(Not::Found));
            }
            let everyone = about.everyone;
            if is_over(everyone, question, tells)? {
                return Ok(Err(Not::Open));
            }
            if !about.may_ask(&asker)? {
                return Ok(Err(Not::MayAsk));
            }
            let asked = kept::asked(everyone, &question.id)?;
            if again_from(&asked, everyone.now()).is_some() {
                return Ok(Err(Not::Again));
            }
            let can_be: BTreeSet<_> = about.askable_by(&asker)?.into_iter().filter(|(_, one)| one.not.is_none()).map(|(person, _)| person).collect();
            let people: Vec<_> = asked.into_iter().filter(|one| one.answer.is_none() && can_be.contains(&one.person)).map(|one| one.person).collect();
            if people.is_empty() {
                return Ok(Err(Not::AnybodyLeft));
            }
            if about.has_asked_enough(&asker)? {
                return Ok(Err(Not::TooManyADay));
            }
            for person in &people {
                kept::ask_again(everyone, &question.id, person)?;
            }
            goes_to(everyone, question, &people, tells)?;
            tells.again(Again::Asks, [asker]);
            tells.again(Again::Notices, people);
            Ok(Ok(()))
        });
        again.await
    }
}

/// Keeps a question and has everybody whom it concerns told.
fn keep(everyone: &Everyone<'_>, question: &Question, to: &[String], written: Option<&Written>, tells: &mut Tells) -> Answer<()> {
    question.insert(everyone)?;
    for person in to {
        let until = question.timed.then_some(question.until);
        kept::ask(everyone, &question.id, person, reminder(question.asked_at, until, &zone_of(everyone, person)?))?;
    }
    if let Some(written) = written {
        written.became(everyone, &question.id)?;
        if written.routine.is_some() {
            tells.again(Again::Notices, [&question.asker]);
        }
    }
    goes_to(everyone, question, to, tells)?;
    tell_all(everyone, question, to, tells)
}

/// Notes that the question goes to these people, for the limits, and has it told to their phones.
fn goes_to(everyone: &Everyone<'_>, question: &Question, people: &[String], tells: &mut Tells) -> Answer<()> {
    for person in people {
        tells.phone(person, &question.id);
    }
    kept::note_sent(everyone, &format!("sd_{}", secrets::random::<12>()), &question.asker, people)
}

/// From when a question can be asked again: a day after it was the last time. `None` when it can be now.
pub(super) fn again_from(asked: &[kept::Asked], now: Time) -> Option<Time> {
    asked.iter().filter(|one| one.times > 1).map(|one| one.at + DAY).max().filter(|from| *from > now)
}
