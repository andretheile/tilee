//! What each person sees of a question. Nowhere else is it decided who gets a name.

use std::collections::BTreeMap;
use std::sync::Arc;

use schemars::JsonSchema;
use serde::Serialize;
use serde_json::Value;
use tilee_boards::TileId;
use tilee_channels::{self as channels, Notice, NoticeTile, Pressed};
use tilee_chat::{Settled, SettledSince};
use tilee_kit::{Answer, Everyone, Time};
use tilee_rules::Language;
use tilee_rules::fits::Plain;
use tilee_rules::item_change::ItemChange;

use super::about::{About, zone_of};
use super::asking::again_from;
use super::kept::{self, Asked, Question, Stop, Which};
use super::telegram::{self, How, Press};
use super::text::item_name;
use super::words::outcome;
use super::{Ending, Entered, Not, Presser};
use crate::notices::{Entry, Facts};
use crate::{Actor, Sharing};

/// At most this many questions in one answer.
const LISTED: u32 = 300;

/// A question as one of the people it concerns sees it.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Ask {
    pub(super) id: String,
    /// The tile as this person's board names it.
    #[serde(rename = "ref")]
    pub(super) address: String,
    pub(super) title: String,
    /// The names of the tile's owner and of who asks.
    pub(super) owner: String,
    pub(super) asker: String,
    pub(super) by_me: bool,
    pub(super) by_owner: bool,
    pub(super) text: String,
    /// The first is the yes.
    pub(super) answers: Vec<String>,
    /// So many yes settle it, or 0 for everybody.
    pub(super) need: u32,
    pub(super) at: Time,
    /// When it ends by itself, and whether the asker gave that time.
    pub(super) until: Time,
    pub(super) timed: bool,
    pub(super) ending: Option<Ending>,
    pub(super) ended_at: Option<Time>,
    /// How many were asked, and how many gave each answer.
    pub(super) asked: usize,
    pub(super) counts: Vec<usize>,
    /// For somebody who was asked.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) mine: Option<Mine>,
    /// For the asker and the tile's owner: everybody who was asked, and how many cannot be asked any more.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) people: Option<Vec<Answered>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) gone: Option<usize>,
    /// For its asker, while it was asked again within a day: from when it can be once more.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) again_from: Option<Time>,
    /// For the people of a tile that knows them: the answers of those who said yes to being shown.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) named: Option<Vec<Answered>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) change: Option<Carried>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) entered: Option<Entered>,
}

#[derive(Clone, Debug, Serialize, JsonSchema)]
#[schemars(inline)]
pub(super) struct Mine {
    pub answer: Option<usize>,
}

/// Somebody who was asked, and which answer they gave.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[schemars(rename = "AskedPerson")]
pub(super) struct Answered {
    id: String,
    pub name: String,
    pub answer: Option<usize>,
}

/// What the first yes enters in the tile.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[schemars(rename = "AskChange")]
pub(super) struct Carried {
    list: String,
    id: String,
    /// What the thing in the tile is called.
    pub item: String,
    #[schemars(with = "Vec<(String, Plain)>")]
    pub values: Vec<(String, Value)>,
    #[serde(skip)]
    change: ItemChange,
    #[serde(skip)]
    tile: TileId,
}

impl Carried {
    /// Without what the thing is called, which only the tile's contents say.
    pub fn of(change: &ItemChange, owner: &str, tile: &tilee_rules::names::TileName) -> Self {
        Self {
            list: change.list().to_owned(),
            id: change.id().to_owned(),
            item: String::new(),
            values: change.values().map(|(key, value)| (key, value.clone())).collect(),
            change: change.clone(),
            tile: TileId { owner: owner.into(), name: tile.clone() },
        }
    }
}

impl Ask {
    /// The question in numbers, without whom it is for.
    fn in_numbers(question: &Question, asked: &[Asked]) -> Self {
        let words = question.words.clone();
        let (ended_at, ending) = question.ended.unzip();
        Self {
            id: question.id.clone(),
            address: question.tile.to_string(),
            title: question.tile.to_string(),
            owner: String::new(),
            asker: String::new(),
            by_me: false,
            by_owner: question.asker == question.owner,
            counts: (0..words.answers.len()).map(|answer| asked.iter().filter(|one| one.answer == Some(answer)).count()).collect(),
            text: words.text,
            answers: words.answers,
            need: words.need,
            at: question.asked_at,
            until: question.until,
            timed: question.timed,
            ending,
            ended_at,
            asked: asked.len(),
            mine: None,
            people: None,
            gone: None,
            again_from: None,
            named: None,
            change: question.change.as_ref().map(|agreed| Carried::of(&agreed.change, &question.owner, &question.tile)),
            entered: question.entered,
        }
    }

    /// The question as `person` sees it; `None` when it is none of theirs now, as they do not have the tile, or were asked
    /// and it ended without them.
    fn to(about: &About<'_>, question: &Question, person: &str, language: Language) -> Answer<Option<Self>> {
        let everyone = about.everyone;
        if !about.has(person)? {
            return Ok(None);
        }
        let asked = kept::asked(everyone, &question.id)?;
        let known = about.known_to(&question.asker)?;
        let mine = asked.iter().find(|one| one.person == person).filter(|one| known.contains_key(person) && (question.ended.is_none() || one.answer.is_some()));
        let is_asker = person == question.asker;
        let sees_all = is_asker || person == question.owner;
        if !sees_all && mine.is_none() {
            return Ok(None);
        }
        let name = |account: &str| Ok::<_, tilee_kit::Refusal>(everyone.account(account)?.map(|account| account.name).unwrap_or_default());
        let people = if sees_all {
            let mut people = Vec::new();
            for one in &asked {
                // The owner knows them by their handles, and whoever only changes the tile by its own ids of them.
                let id = if person == question.owner { everyone.handle(&one.person)? } else { known.get(&one.person).cloned() };
                if let Some(id) = id {
                    people.push(Answered { id, name: name(&one.person)?, answer: one.answer });
                }
            }
            Some(people)
        } else {
            None
        };
        let shown = about.named_to(person)?;
        let named =
            |one: &Asked| shown.get(&one.person).filter(|_| one.answer.is_some()).map(|shown| Answered { id: shown.id.clone(), name: shown.name.clone(), answer: one.answer });
        Ok(Some(Self {
            address: about.address_for(person)?,
            title: about.title(language).to_owned(),
            owner: name(&question.owner)?,
            asker: name(&question.asker)?,
            by_me: is_asker,
            mine: mine.map(|one| Mine { answer: one.answer }),
            people,
            gone: sees_all.then_some(question.gone),
            again_from: again_from(&asked, everyone.now()).filter(|_| is_asker && question.ended.is_none()),
            named: (!shown.is_empty()).then(|| asked.iter().filter_map(named).collect()),
            ..Self::in_numbers(question, &asked)
        }))
    }

    fn tile(&self) -> NoticeTile<'_> {
        NoticeTile { widget: &self.address, title: Some(&self.title) }
    }

    /// Whether the tile is that of the person who sees this.
    pub(super) fn is_own(&self) -> bool {
        !self.address.starts_with('@')
    }
}

/// What a person wants no more questions from.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "AskStop")]
pub(super) struct Stopped {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    tile: Option<StoppedTile>,
    /// The name of who asked.
    #[serde(skip_serializing_if = "Option::is_none")]
    person: Option<String>,
    at: Time,
}

#[derive(Serialize, JsonSchema)]
#[schemars(inline)]
struct StoppedTile {
    title: Option<String>,
    owner: String,
}

impl Sharing {
    /// Every question that concerns the person: the open ones, then those that ended, the newest first.
    pub(super) async fn questions(self: &Arc<Self>, person: &str) -> Answer<Vec<Ask>> {
        self.end_what_is_due().await?;
        self.find_questions(person, Which::All).await
    }

    /// One question as the person sees it.
    pub(super) async fn question(self: &Arc<Self>, person: &str, id: &str) -> Answer<Option<Ask>> {
        Ok(self.find_questions(person, Which::One(id.to_owned())).await?.pop())
    }

    async fn find_questions(self: &Arc<Self>, person: &str, which: Which) -> Answer<Vec<Ask>> {
        let (whose, person) = (person.to_owned(), person.to_owned());
        let found = self.kit.look_at_all(move |everyone| kept::find(everyone, &whose, &which, LISTED)).await?;
        let boards = self.all_published(found.iter().map(|(_, owner)| owner.clone())).await?;
        let seen = self.kit.look_at_all(move |everyone| {
            let language = everyone.language(&person)?;
            let mut asks = Vec::new();
            for (id, owner) in found {
                let (Some(question), Some(board)) = (kept::question(everyone, &id)?, boards.get(&owner)) else { continue };
                let about = About { everyone, owner: &owner, board, tile: &question.tile };
                asks.extend(Ask::to(&about, &question, &person, language)?);
            }
            Ok(asks)
        });
        let mut asks = seen.await?;
        self.name_items(asks.iter_mut().filter_map(|ask| ask.change.as_mut())).await?;
        Ok(asks)
    }

    /// Fills in what the things are called that these changes are about, as their tiles have them now.
    pub(super) async fn name_items<'a>(&self, carried: impl Iterator<Item = &'a mut Carried>) -> Answer<()> {
        let mut contents: BTreeMap<(Arc<str>, String), Option<Value>> = BTreeMap::new();
        for one in carried {
            let key = (Arc::clone(&one.tile.owner), one.tile.name.to_string());
            if !contents.contains_key(&key) {
                contents.insert(key.clone(), self.contents(&one.tile).await?);
            }
            if let Some(Some(data)) = contents.get(&key) {
                one.item = item_name(data, &one.change);
            }
        }
        Ok(())
    }

    /// What the person wants no more questions from, the newest first, by names only.
    pub(super) async fn stops(self: &Arc<Self>, person: &str) -> Answer<Vec<Stopped>> {
        let whose = person.to_owned();
        let stops = self.kit.look_at_all(move |everyone| kept::stops(everyone, &whose)).await?;
        let owners = stops.iter().filter_map(|(_, stop, _)| if let Stop::Tile { owner, .. } = stop { Some(owner.clone()) } else { None });
        let (boards, person) = (self.all_published(owners).await?, person.to_owned());
        let named = self.kit.look_at_all(move |everyone| {
            let language = everyone.language(&person)?;
            let name = |account: &str| Ok::<_, tilee_kit::Refusal>(everyone.account(account)?.map(|account| account.name).unwrap_or_default());
            let one = |(id, stop, at): (String, Stop, Time)| match stop {
                Stop::Asker(asker) => Ok(Stopped { id, tile: None, person: Some(name(&asker)?), at }),
                Stop::Tile { owner, tile } => {
                    let about = boards.get(&owner).map(|board| About { everyone, owner: &owner, board, tile: &tile });
                    let title = match about {
                        Some(about) if about.has(&person)? => Some(about.title(language).to_owned()),
                        _ => None,
                    };
                    Ok(Stopped { id, tile: Some(StoppedTile { title, owner: name(&owner)? }), person: None, at })
                }
            };
            stops.into_iter().map(one).collect()
        });
        named.await
    }

    /// The questions that wait for a person, and with `also_new` what came of their own. One that they are asked again is
    /// another one.
    pub(crate) async fn question_notices(self: &Arc<Self>, person: &str, also_new: bool) -> Answer<Vec<Entry>> {
        let whose = person.to_owned();
        let keys = self.kit.look_at_all(move |everyone| {
            let mut keys = BTreeMap::new();
            for (id, _) in kept::find(everyone, &whose, &Which::Unanswered, LISTED)? {
                let mine = kept::asked(everyone, &id)?.into_iter().find(|one| one.person == whose);
                if let Some(Asked { times, at, reminded_at, .. }) = mine {
                    let key = format!("ask:{id}:{times}{}", if reminded_at.is_some() { "r" } else { "" });
                    keys.insert(id, (key, reminded_at.map_or(at, |reminded| reminded.max(at))));
                }
            }
            Ok(keys)
        });
        let keys = keys.await?;
        let mut notices = Vec::new();
        for ask in self.find_questions(person, Which::Unanswered).await?.into_iter().filter(|ask| ask.mine.is_some()) {
            if let Some((key, at)) = keys.get(&ask.id) {
                notices.push(Notice::waiting(key, &Facts::Ask { ask: &ask, tile: ask.tile() }).at(*at));
            }
        }
        for prepared in self.prepared_by_routines(person).await? {
            let facts = Facts::AskPrepared { prepared: &prepared, tile: NoticeTile { widget: &prepared.address, title: Some(&prepared.title) } };
            notices.push(Notice::waiting(format!("ask-prepared:{}", prepared.id), &facts).at(prepared.at));
        }
        if also_new {
            let ended = self.find_questions(person, Which::EndedSince(Notice::new_since(self.kit.clock.now()))).await?;
            notices.extend(ended.iter().filter_map(|ask| Some(Notice::news(format!("ask-ended:{}", ask.id), &Facts::AskEnded { ask, tile: ask.tile() }).at(ask.ended_at?))));
        }
        Ok(notices)
    }

    /// What came of the person's questions, for an assistant of theirs, the newest first. With `tiles`, only of those about
    /// these tiles of their own.
    pub(super) async fn settled(self: &Arc<Self>, person: &str, SettledSince { since, tiles, most }: SettledSince) -> Answer<Vec<Settled>> {
        let ended = self.find_questions(person, Which::EndedSince(since)).await?.into_iter();
        let is_meant = |ask: &Ask| ask.ended_at > Some(since) && tiles.as_ref().is_none_or(|tiles| ask.is_own() && tiles.iter().any(|tile| **tile == *ask.address));
        let settled = ended.filter(is_meant).take(most).filter_map(|ask| Some(Settled { at: ask.ended_at?, outcome: outcome(&ask, Language::En), id: ask.id, tile: ask.title }));
        Ok(settled.collect())
    }

    /// What a question says in the chat of this person when it is sent there: one that they are asked, or one that was
    /// prepared for them. `None` when it is no longer theirs, or settled.
    pub(super) async fn in_telegram(self: &Arc<Self>, person: &str, question: &str) -> Answer<Option<channels::Question>> {
        let (whose, id) = (person.to_owned(), question.to_owned());
        let how = self.kit.look_at_all(move |everyone| {
            let mine = kept::asked(everyone, &id)?.into_iter().find(|one| one.person == whose);
            let how = match mine {
                Some(Asked { reminded_at: Some(reminded), at, .. }) if reminded >= at => How::Reminded,
                Some(Asked { times: 2.., .. }) => How::Again,
                _ => How::First,
            };
            Ok((how, everyone.language(&whose)?, zone_of(everyone, &whose)?))
        });
        let (how, language, zone) = how.await?;
        if question.starts_with("pa_") {
            let prepared = self.prepared(person, question).await?.filter(|one| one.ask.is_none());
            return Ok(prepared.and_then(|one| telegram::prepared(&one, &zone, language)));
        }
        let ask = self.question(person, question).await?.filter(|ask| ask.mine.is_some() && ask.ending.is_none());
        Ok(ask.and_then(|ask| telegram::question(&ask, how, language)))
    }

    /// Does what somebody pressed for in their chat; `None` for what is no button of a question. It counts for the person
    /// whose chat it is and for nobody else, whatever the button says.
    pub(super) async fn pressed(self: &Arc<Self>, pressed: Pressed) -> Answer<Option<channels::Answered>> {
        let Some(press) = Press::read(&pressed.data) else { return Ok(None) };
        let person = Arc::clone(&pressed.account);
        // Asked in the step that does it: the chat may be another's by then.
        let still = move |everyone: &Everyone<'_>| if pressed.is_theirs(everyone)? { Ok(()) } else { Err(Not::Found.into()) };
        let by = Presser { person: Arc::clone(&person), by: Actor::Chat(Arc::new(still)) };
        let language = self.kit.look_at_all(move |everyone| Ok(everyone.language(&person)?)).await?;
        let answered = match press {
            Press::Prepared { id, send } => self.pressed_prepared(&by, &id, send, language).await,
            Press::Answer { question, answer } => self.pressed_answer(&by, &question, answer, language).await,
        };
        match answered {
            Err(why) if why.code() == "not_found" => Ok(Some(telegram::gone(language))),
            answered => answered.map(Some),
        }
    }

    async fn pressed_answer(self: &Arc<Self>, by: &Presser, question: &str, answer: usize, language: Language) -> Answer<channels::Answered> {
        let is_over = match self.answer(by, question, answer as i64).await? {
            Ok(()) => false,
            Err(Not::Open) => true,
            // No button of the hub's has an answer that the question does not have.
            Err(Not::Answers) => return Ok(channels::Answered { now: None, ..telegram::gone(language) }),
            Err(not) => return Err(not.into()),
        };
        // Settled without their answer, it is not shown to them any more.
        let Some(ask) = self.question(&by.person, question).await? else { return Ok(telegram::over(language)) };
        let Some(given) = ask.mine.as_ref().and_then(|mine| mine.answer) else { return Ok(telegram::over(language)) };
        let said = if is_over { telegram::settled(language).to_owned() } else { telegram::yours(&ask.answers[given], language) };
        Ok(channels::Answered { said, now: telegram::question(&ask, How::First, language) })
    }
}

#[cfg(test)]
pub(super) mod tests {
    use tilee_rules::names::TileName;

    use super::*;

    /// A question to one person, which Anna asks about her tile, as that person sees it.
    pub fn ask() -> Ask {
        Ask {
            id: "as_0123456789abcdef".into(),
            address: "@anna/rides".into(),
            title: "Rides".into(),
            owner: "Anna".into(),
            asker: "Anna".into(),
            by_me: false,
            by_owner: true,
            text: "Who can drive?".into(),
            answers: vec!["Yes".into(), "No".into()],
            need: 1,
            at: Time(0),
            until: Time(0),
            timed: false,
            ending: None,
            ended_at: None,
            asked: 1,
            counts: vec![0, 0],
            mine: Some(Mine { answer: None }),
            people: None,
            gone: None,
            again_from: None,
            named: None,
            change: None,
            entered: None,
        }
    }

    /// The same as Anna sees it at its end: Theo, Mira, Noor and Ben gave these answers.
    pub fn ended(ending: Ending, need: u32, answers: &[&str], given: &[Option<usize>]) -> Ask {
        let people = ["Theo", "Mira", "Noor", "Ben", "Kim"].iter().zip(given).map(|(name, answer)| Answered { id: (*name).into(), name: (*name).into(), answer: *answer });
        Ask {
            address: "rides".into(),
            answers: answers.iter().map(|answer| (*answer).into()).collect(),
            need,
            ending: Some(ending),
            asked: given.len(),
            counts: (0..answers.len()).map(|i| given.iter().filter(|answer| **answer == Some(i)).count()).collect(),
            mine: None,
            people: Some(people.collect()),
            gone: Some(0),
            ..ask()
        }
    }

    /// What a yes enters, in something that is called this.
    pub fn carried(change: &ItemChange, item: &str) -> Carried {
        Carried { item: item.into(), ..Carried::of(change, "anna", &TileName::try_from("rides").unwrap()) }
    }
}
