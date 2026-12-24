//! What becomes of a question: its answers, its end, and what follows from both.

use std::collections::HashSet;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use tilee_boards::{Board, NotChanged, TileId, View, Writer};
use tilee_channels::{Channel, TileLine};
use tilee_chat::Ended;
use tilee_kit::limits::Rate;
use tilee_kit::{Answer, Deleting, Everyone, Refusal, secrets};
use tilee_rules::item_change::{ItemChange, NotMade, Place, Word, Words};
use tilee_storage::State;

use super::about::{About, zone_of};
use super::asking::DAY;
use super::kept::{self, Agreed, Question, Stop};
use super::prepared::drop_written;
use super::times::in_daytime;
use super::words::outcome;
use super::{DAYS, Done, EVERYBODY, Ending, Entered, KEPT_DAYS, Not, Presser};
use crate::tells::{Again, Tells};
use crate::{Sharing, people};

/// How often the hub looks what is due.
const ROUND: Duration = Duration::from_secs(30);
/// How often a person presses for something about questions within a minute, answers included.
const PRESSES: usize = 60;

/// What is remembered of questions while the hub runs.
pub(crate) struct Asking {
    pub(super) presses: Rate<Arc<str>>,
    /// The questions whose change is being entered now.
    entering: Mutex<HashSet<String>>,
}

impl Default for Asking {
    fn default() -> Self {
        Self { presses: Rate::new(PRESSES, Duration::from_secs(60)).room_for(100_000), entering: Mutex::default() }
    }
}

/// Has the hub look after questions by itself.
pub(crate) fn begin(sharing: &Arc<Sharing>) {
    let weak = Arc::downgrade(sharing);
    sharing.kit.on(move |Deleting { account }| {
        if let Some(this) = weak.upgrade() {
            let account = Arc::clone(account);
            this.clone().aside("ask.leave-failed", async move { this.leaves_questions(&account).await });
        }
    });
    let weak = Arc::downgrade(sharing);
    sharing.kit.on(move |Ended { account, run, told_on, .. }: &Ended| {
        if let Some(this) = weak.upgrade().filter(|_| told_on.contains(&Channel::Telegram)) {
            let (person, run) = (Arc::clone(account), run.id.clone());
            this.clone().aside("ask.not-put", async move { this.puts_in_telegram(person, run).await });
        }
    });
    let (says, does) = (Arc::downgrade(sharing), Arc::downgrade(sharing));
    sharing.channels.asks(
        move |person, question| {
            let this = says.upgrade();
            async move { if let Some(this) = this { this.in_telegram(&person, &question).await } else { Ok(None) } }
        },
        move |pressed| {
            let this = does.upgrade();
            async move { if let Some(this) = this { this.pressed(pressed).await } else { Ok(None) } }
        },
    );
    let settled = Arc::downgrade(sharing);
    sharing.chat.asks_settled(move |person, which| {
        let this = settled.upgrade();
        async move { if let Some(this) = this { this.settled(&person, which).await } else { Ok(Vec::new()) } }
    });
    let weak = Arc::downgrade(sharing);
    sharing.kit.work.every("asks", ROUND, move || {
        let this = weak.upgrade();
        async move {
            match this {
                Some(this) => this.round().await,
                None => Ok(()),
            }
        }
    });
}

// --- one step of it

/// Has everybody whom the question concerns ask for their questions again, and these for what waits for them.
pub(super) fn tell_all(everyone: &Everyone<'_>, question: &Question, notices: &[String], tells: &mut Tells) -> Answer<()> {
    tells.again(Again::Asks, kept::asked(everyone, &question.id)?.into_iter().map(|one| one.person));
    tells.again(Again::Asks, [&question.asker, &question.owner]);
    tells.again(Again::Notices, notices);
    Ok(())
}

/// Ends a question, once.
fn end(everyone: &Everyone<'_>, question: &Question, ending: Ending, tells: &mut Tells) -> Answer<()> {
    if !question.end(everyone, ending)? {
        return Ok(());
    }
    let asked = kept::asked(everyone, &question.id)?.into_iter().map(|one| one.person);
    tell_all(everyone, question, &asked.chain([question.asker.clone()]).collect::<Vec<_>>(), tells)?;
    if ending != Ending::Closed {
        tells.over(&question.id);
    }
    Ok(())
}

/// Ends an open question when enough said yes, or when everybody who can has answered; and says whether it did.
fn end_if_decided(everyone: &Everyone<'_>, question: &Question, tells: &mut Tells) -> Answer<bool> {
    if question.ended.is_some() {
        return Ok(false);
    }
    let (need, asked) = (question.words.need, kept::asked(everyone, &question.id)?);
    let yes = asked.iter().filter(|one| one.answer == Some(0)).count();
    let have_all_answered = asked.iter().all(|one| one.answer.is_some());
    let ending = match need {
        EVERYBODY if have_all_answered && !asked.is_empty() => Ending::Settled,
        need if need != EVERYBODY && yes >= need as usize => Ending::Settled,
        _ if have_all_answered => Ending::Short,
        _ => return Ok(false),
    };
    end(everyone, question, ending, tells)?;
    Ok(true)
}

/// Whether the question has ended. One whose time is up ends here, when the round has not come yet.
pub(super) fn is_over(everyone: &Everyone<'_>, question: &Question, tells: &mut Tells) -> Answer<bool> {
    let is_late = question.ended.is_none() && question.until <= everyone.now();
    if is_late {
        end(everyone, question, Ending::Time, tells)?;
    }
    Ok(is_late || question.ended.is_some())
}

pub(super) fn end_due(everyone: &Everyone<'_>, tells: &mut Tells) -> Answer<()> {
    kept::questions_due(everyone)?.iter().try_for_each(|question| end(everyone, question, Ending::Time, tells))
}

/// Takes people off a question with their answers. It may be decided then.
fn take_off(everyone: &Everyone<'_>, question: &Question, people: &[String], tells: &mut Tells) -> Answer<()> {
    kept::take_off(everyone, &question.id, people)?;
    tells.again(Again::Asks, people);
    tells.again(Again::Notices, people);
    if !end_if_decided(everyone, question, tells)? {
        tell_all(everyone, question, &[], tells)?;
    }
    Ok(())
}

fn delete(everyone: &Everyone<'_>, question: &Question, tells: &mut Tells) -> Answer<()> {
    let concerned: Vec<_> = kept::asked(everyone, &question.id)?.into_iter().map(|one| one.person).chain([question.asker.clone()]).collect();
    tell_all(everyone, question, &concerned, tells)?;
    kept::delete_question(everyone, &question.id)
}

/// What follows for questions from who has the owner's tiles now, and whom these name: one about a tile that is gone, that
/// is shared with nobody by name any more or that its asker lost goes. People who lost the tile, or of whom the asker may no
/// longer know, are taken off the others. While its owner is suspended a tile is shown to nobody, and nothing goes by that.
pub(crate) fn follow(everyone: &Everyone<'_>, owner: &str, board: &Arc<Board>, tells: &mut Tells) -> Answer<()> {
    kept::keep_stops_of(everyone, owner, |tile| board.tiles.contains_key(tile))?;
    let is_served = everyone.state(owner)? == State::Served;
    for question in kept::questions_about(everyone, owner)? {
        let about = About { everyone, owner, board, tile: &question.tile };
        let shared_with = everyone.people(owner, &question.tile)?;
        let is_lost = is_served && question.asker != owner && !about.has(&question.asker)?;
        if !board.tiles.contains_key(&question.tile) || shared_with.is_empty() || is_lost {
            delete(everyone, &question, tells)?;
        } else if is_served {
            let known = about.known_to(&question.asker)?;
            let asked = kept::asked(everyone, &question.id)?.into_iter().map(|one| one.person);
            let left: Vec<_> = asked.filter(|person| !known.contains_key(person) || person != owner && !shared_with.contains(person)).collect();
            if !left.is_empty() {
                take_off(everyone, &question, &left, tells)?;
            }
        }
    }
    for written in kept::unsent_about(everyone, owner)? {
        let about = About { everyone, owner, board, tile: &written.tile };
        if !board.tiles.contains_key(&written.tile) || is_served && !about.may_ask(&written.asker)? {
            drop_written(everyone, &written, tells)?;
        } else {
            // It may go to others now than before.
            tells.again(Again::Asks, [&written.asker]);
        }
    }
    Ok(())
}

/// Reminds whoever is due and has not answered, once, and by day on their own clock: at night it is put off to the morning,
/// and left out when the question is over by then.
fn remind(everyone: &Everyone<'_>, tells: &mut Tells) -> Answer<()> {
    for (question, person, until) in kept::reminders_due(everyone)? {
        let at = in_daytime(everyone.now(), &zone_of(everyone, &person)?);
        if at != everyone.now() {
            kept::remind_at(everyone, &question, &person, Some(at).filter(|at| *at < until))?;
            continue;
        }
        kept::reminded(everyone, &question, &person)?;
        tells.again(Again::Notices, [&person]);
        tells.phone(&person, &question);
    }
    Ok(())
}

// --- what somebody presses for

impl Sharing {
    /// Does something with a question that is there, as the board of its tile's owner is now.
    pub(super) async fn with_question<T: Send + 'static>(
        self: &Arc<Self>,
        by: &Presser,
        question: &str,
        work: impl FnOnce(&About<'_>, &Question, &mut Tells) -> Answer<Done<T>> + Send + 'static,
    ) -> Answer<Done<T>> {
        let id = question.to_owned();
        let owner = self.kit.look_at_all(move |everyone| Ok(kept::question(everyone, &id)?.map(|question| question.owner))).await?;
        let Some(owner) = owner else { return Ok(Err(Not::Found)) };
        let id = question.to_owned();
        let done = self.write(by.by.clone(), &owner, move |everyone, board, tells| {
            let Some(question) = kept::question(everyone, &id)? else { return Ok(Err(Not::Found)) };
            work(&About { everyone, owner: &question.owner, board, tile: &question.tile }, &question, tells)
        });
        done.await
    }

    /// Keeps the person's answer, which may settle the question. They can change it until then.
    pub(super) async fn answer(self: &Arc<Self>, by: &Presser, question: &str, answer: i64) -> Answer<Done<()>> {
        let person = by.person.to_string();
        let kept = self.with_question(by, question, move |about, question, tells| {
            let everyone = about.everyone;
            let mine = kept::asked(everyone, &question.id)?.into_iter().find(|one| one.person == person);
            let mine = done!(mine.ok_or(Not::Found));
            // They may have lost the tile meanwhile, or the asker may no longer know of them.
            if !about.has(&person)? || !about.known_to(&question.asker)?.contains_key(&person) {
                return Ok(Err(Not::Found));
            }
            if is_over(everyone, question, tells)? {
                return Ok(Err(Not::Open));
            }
            let answer = usize::try_from(answer).ok().filter(|answer| *answer < question.words.answers.len());
            let answer = done!(answer.ok_or(Not::Answers));
            if mine.answer != Some(answer) {
                kept::keep_answer(everyone, &question.id, &person, answer)?;
                if !end_if_decided(everyone, question, tells)? {
                    tell_all(everyone, question, &[person], tells)?;
                }
            }
            Ok(Ok(()))
        });
        kept.await
    }

    /// Ends the question, or has it gone with its answers. Its asker and the tile's owner may.
    pub(super) async fn close(self: &Arc<Self>, by: &Presser, question: &str, goes: bool) -> Answer<Done<()>> {
        let person = by.person.to_string();
        let closed = self.with_question(by, question, move |about, question, tells| {
            if question.asker != person && question.owner != person {
                return Ok(Err(Not::Found));
            }
            if goes {
                delete(about.everyone, question, tells)?
            } else {
                end(about.everyone, question, Ending::Closed, tells)?
            }
            Ok(Ok(()))
        });
        closed.await
    }

    /// The person wants no more questions from the tile of this one, or from whoever asks it. What of that waits for them
    /// goes.
    pub(super) async fn stop(self: &Arc<Self>, by: &Presser, question: &str, from_asker: bool) -> Answer<Done<()>> {
        let person = by.person.to_string();
        let stopped = self.with_question(by, question, move |about, question, tells| {
            let everyone = about.everyone;
            if !kept::asked(everyone, &question.id)?.iter().any(|one| one.person == person) {
                return Ok(Err(Not::Found));
            }
            let from = if from_asker { Stop::Asker(question.asker.clone()) } else { Stop::Tile { owner: question.owner.clone(), tile: question.tile.clone() } };
            kept::stop(everyone, &format!("no_{}", secrets::random::<12>()), &person, &from)?;
            for waits in kept::unanswered(everyone, &person, &from)? {
                if let Some(question) = kept::question(everyone, &waits)? {
                    take_off(everyone, &question, std::slice::from_ref(&person), tells)?;
                }
            }
            Ok(Ok(()))
        });
        stopped.await
    }
}

// --- what the hub does by itself

/// What is to be entered in a tile.
struct ToEnter {
    tile: TileId,
    asker: String,
    change: ItemChange,
    place: Place,
    today: String,
    name: String,
    /// The tile's own id of whoever said yes first, where it knows them.
    person: Option<String>,
}

/// The change of a question is being entered until this is dropped.
struct Entering<'a>(&'a Asking, &'a str);

impl Asking {
    fn enters<'a>(&'a self, question: &'a str) -> Option<Entering<'a>> {
        self.entering.lock().unwrap_or_else(PoisonError::into_inner).insert(question.to_owned()).then_some(Entering(self, question))
    }
}

impl Drop for Entering<'_> {
    fn drop(&mut self) {
        self.0.entering.lock().unwrap_or_else(PoisonError::into_inner).remove(self.1);
    }
}

impl Sharing {
    /// What is due ends, who is due is reminded, what is old goes, and what a hub that ended left to be entered is.
    async fn round(self: &Arc<Self>) -> Answer<()> {
        let this = Arc::clone(self);
        let left = self.kit.change_all(move |everyone| {
            let (now, mut tells) = (everyone.now(), Tells::default());
            end_due(everyone, &mut tells)?;
            remind(everyone, &mut tells)?;
            for written in kept::unsent_before(everyone, now - DAY * DAYS)? {
                drop_written(everyone, &written, &mut tells)?;
            }
            kept::sweep(everyone, now - DAY * KEPT_DAYS, now - DAY)?;
            tells.once_kept(everyone, &this, "")?;
            kept::to_be_entered(everyone)
        });
        for question in left.await? {
            self.follow_up(&question).await?;
        }
        Ok(())
    }

    /// Ends what is due when somebody looks before the round comes.
    pub(super) async fn end_what_is_due(self: &Arc<Self>) -> Answer<()> {
        if self.kit.look_at_all(|everyone| Ok(kept::questions_due(everyone)?.is_empty())).await? {
            return Ok(());
        }
        let this = Arc::clone(self);
        let ended = self.kit.change_all(move |everyone| {
            let mut tells = Tells::default();
            end_due(everyone, &mut tells)?;
            tells.once_kept(everyone, &this, "")?;
            Ok(())
        });
        ended.await
    }

    /// What follows from the end of a question: its change is entered in the tile, and its asker is told what came of it.
    pub(crate) async fn follow_up(self: &Arc<Self>, question: &str) -> Answer<()> {
        let Some(_entering) = self.asking.enters(question) else { return Ok(()) };
        let id = question.to_owned();
        let Some(found) = self.kit.look_at_all(move |everyone| kept::question(everyone, &id)).await? else { return Ok(()) };
        if found.is_to_be_entered() {
            let entered = match self.to_enter(&found).await? {
                Some(what) => self.enter(question, what).await,
                None => Entered::Unnamed,
            };
            let this = Arc::clone(self);
            let noted = self.kit.change_all(move |everyone| {
                let mut tells = Tells::default();
                let noted = found.enter(everyone, entered)?;
                tell_all(everyone, &found, std::slice::from_ref(&found.asker), &mut tells)?;
                tells.once_kept(everyone, &this, &found.owner)?;
                Ok(noted)
            });
            if !noted.await? {
                return Ok(());
            }
        } else if found.change.is_some() && matches!(found.ended, Some((_, Ending::Settled))) {
            // Another one was faster, and has told it.
            return Ok(());
        }
        self.tell_asker(question).await
    }

    /// What the hub fills in for whoever said yes first. `None` when the tile may not hold it: nobody said yes, or the tile
    /// knows its people, and not this one by name.
    async fn to_enter(self: &Arc<Self>, question: &Question) -> Answer<Option<ToEnter>> {
        let Some(Agreed { change, place }) = question.change.clone() else { return Ok(None) };
        let tile = TileId { owner: question.owner.as_str().into(), name: question.tile.clone() };
        let (sharing, id, asker, board) = (Arc::clone(self), question.id.clone(), question.asker.clone(), self.published(&question.owner).await?);
        let filled = self.kit.look_at_all(move |everyone| {
            let board = sharing.boards.here(&tile.owner, View::Published).unwrap_or(board);
            let Some(first) = kept::first_yes(everyone, &id)? else { return Ok(None) };
            let Some(account) = everyone.account(&first)? else { return Ok(None) };
            let about = About { everyone, owner: &tile.owner, board: &board, tile: &tile.name };
            let person = about.people()?.map(|people| people.shown()).transpose()?.into_iter().flatten().find(|(account, _)| *account == first).map(|(_, shown)| shown.id);
            let names = change.needs(Word::Person) || change.needs(Word::Name) && people::is_switched(everyone, &tile.owner, &tile.name)?;
            if names && person.is_none() {
                return Ok(None);
            }
            let today = zone_of(everyone, &asker)?.day(everyone.now().0).to_string();
            Ok(Some(ToEnter { today, name: account.name, person, change, place, asker, tile }))
        });
        filled.await
    }

    /// Enters it as the asker's own change, with the right that they have now. The question's id stands where a run's would,
    /// so that it is a change of its own and can be undone by itself.
    async fn enter(&self, question: &str, what: ToEnter) -> Entered {
        let ToEnter { tile, asker, change, place, today, name, person } = what;
        let writer = Writer::person_for(asker, question);
        let entered = self.boards.change_in(&writer, &tile, move |data| {
            let words = Words { today: Some(&today), name: Some(&name), person: person.as_deref() };
            change.make(data, words, Some(&place))
        });
        match entered.await {
            Ok(_) => Entered::Made,
            Err(NotChanged::Item(NotMade::Gone)) => Entered::Gone,
            Err(NotChanged::Item(NotMade::Made | NotMade::Changed)) => Entered::Changed,
            Err(NotChanged::Item(NotMade::NoWord(_))) => Entered::Unnamed,
            Err(NotChanged::Refused(why)) if matches!(why.status().as_u16(), 401 | 403 | 404) => Entered::NoRight,
            Err(NotChanged::Refused(why)) => {
                if why.status().is_server_error() {
                    self.kit.log.warn("ask.enter-failed", &[("account", &format_args!("@{}", tile.owner)), ("tile", &tile.name), ("error", &why)]);
                }
                Entered::Failed
            }
        }
    }

    /// The one message to the asker that it is settled, or that its time is up.
    async fn tell_asker(self: &Arc<Self>, question: &str) -> Answer<()> {
        let id = question.to_owned();
        let ended = self.kit.look_at_all(move |everyone| Ok(kept::question(everyone, &id)?.filter(|question| !matches!(question.ended, None | Some((_, Ending::Closed))))));
        let Some(Question { asker, id, .. }) = ended.await? else { return Ok(()) };
        let Some(ask) = self.question(&asker, &id).await? else { return Ok(()) };
        let channels = self.channels.clone();
        let tell = self.kit.change_all(move |everyone| {
            let (text, owner) = (outcome(&ask, everyone.language(&asker)?), (!ask.is_own()).then_some(&ask.owner[..]));
            Ok(channels.show_line(everyone, &asker, &TileLine { tile: &ask.address, title: &ask.title, owner, text: &text })?)
        });
        tell.await?;
        Ok(())
    }

    /// An account is about to be deleted. Those who asked it, and those whom it asked, hear of that; its own questions and
    /// what it prepared go.
    async fn leaves_questions(self: &Arc<Self>, account: &str) -> Answer<()> {
        let (this, account) = (Arc::clone(self), account.to_owned());
        let left = self.kit.change_all(move |everyone| {
            let mut tells = Tells::default();
            for question in kept::questions_with(everyone, &account)? {
                delete(everyone, &question, &mut tells)?;
            }
            for question in kept::questions_to(everyone, &account)? {
                take_off(everyone, &question, std::slice::from_ref(&account), &mut tells)?;
            }
            for written in kept::unsent_about(everyone, &account)? {
                drop_written(everyone, &written, &mut tells)?;
            }
            for written in kept::unsent_to(everyone, &account)? {
                tells.again(Again::Asks, [&written.asker]);
                tells.again(Again::Notices, [&written.asker]);
            }
            tells.once_kept(everyone, &this, &account)?;
            Ok(())
        });
        left.await
    }
}

/// The refusal of a press for too much at once.
pub(super) fn too_fast(sharing: &Sharing, person: &Arc<str>) -> Answer<()> {
    let taken = sharing.asking.presses.take(Arc::clone(person), sharing.kit.clock.now());
    taken.map_err(|wait| Refusal::too_many(wait, "too many at once; try again in a moment"))
}
