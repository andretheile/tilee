//! Questions in people's chats, with buttons below. Another area has the questions: it says what one says when it goes, and
//! does what a press is for. Those about [topics] are the hub's own. Whose press it is is decided by the chat it comes from, and never by what it carries.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use tilee_kit::limits::Rate;
use tilee_kit::{Answer, Everyone};
use tilee_net::{Button, Press, Words};
use tilee_storage::{Result, State};

use super::pairing::{account_of, chat_of};
use super::{OUTBOX, PRESSES, Telegram, topics, words};
use crate::Later;
use crate::turns::{Turn, Turns};

/// Of how many accounts a press is answered at once.
const PLACES: usize = 20;
/// How many presses of one account are looked at in a minute.
const A_MINUTE: usize = 60;

/// What a question says in a person's chat.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Question {
    /// It goes as it is, and is no Markdown.
    pub text: String,
    /// Rows of them. Without any, nothing can be pressed any more.
    pub buttons: Vec<Vec<Button>>,
}

/// A press on a button below a question.
pub struct Pressed {
    /// Whose chat it was pressed in.
    pub account: Arc<str>,
    /// What the button carries, as the person's app sent it, which may be one of their own.
    pub data: String,
    chat: i64,
}

/// What came of a press.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Answered {
    /// The short word that is on the screen for a moment.
    pub said: String,
    /// What the message says from now on, unless it stays as it is.
    pub now: Option<Question>,
}

/// Says what a question says now.
pub type Says = Box<dyn Fn(Arc<str>, String) -> Later<Option<Question>> + Send + Sync>;

impl Question {
    pub(super) fn words(&self) -> Words<'_> {
        Words::Buttons { text: &self.text, rows: &self.buttons }
    }
}

impl Pressed {
    /// Whether the chat is still this person's. What a press does is done only in a step in which it is.
    pub fn is_theirs(&self, everyone: &Everyone<'_>) -> Result<bool> {
        Ok(chat_of(everyone, &self.account)? == Some(self.chat) && everyone.state(&self.account)? == State::Served)
    }
}

/// The presses that wait to be answered.
pub struct Presses {
    waiting: Mutex<HashMap<Arc<str>, VecDeque<Waiting>>>,
    often: Rate<Arc<str>>,
    /// Two presses of one person are answered in their order.
    turns: Turns,
}

struct Waiting {
    press: Press,
    /// It is not looked at, as there were too many, and the person is told so.
    too_many: Option<&'static str>,
}

impl Default for Presses {
    fn default() -> Self {
        Self { waiting: Mutex::default(), often: Rate::new(A_MINUTE, Duration::from_secs(60)), turns: Turns::default() }
    }
}

impl Presses {
    /// The first of each account, unless one of it is being answered.
    fn next(&self, places: usize) -> Vec<(Arc<str>, Waiting, Turn)> {
        let mut next = Vec::new();
        self.waiting.lock().unwrap_or_else(PoisonError::into_inner).retain(|account, waiting| {
            if next.len() < places
                && let Some(turn) = self.turns.take(account)
            {
                next.extend(waiting.pop_front().map(|press| (Arc::clone(account), press, turn)));
            }
            !waiting.is_empty()
        });
        next
    }
}

impl Telegram {
    /// Has somebody have the questions. Until then those that are to be asked wait, and nothing can be pressed.
    pub fn asks<F: Future<Output = Answer<Option<Answered>>> + Send + 'static>(self: &Arc<Self>, says: Says, pressed: impl Fn(Pressed) -> F + Send + Sync + 'static) {
        if self.questions.set(says).is_err() {
            return;
        }
        let (finds, answers, pressed) = (Arc::clone(self), Arc::clone(self), Arc::new(pressed));
        let next = move |places| std::future::ready(Ok(finds.presses.next(places)));
        let each = move |(account, waiting, turn)| Arc::clone(&answers).answer(account, waiting, turn, Arc::clone(&pressed));
        let work = &self.shared.kit.work;
        work.queue(PRESSES, Duration::from_secs(5), PLACES, next, each);
        work.soon(OUTBOX);
    }

    pub(super) fn has_questions(&self) -> bool {
        self.questions.get().is_some()
    }

    pub(super) async fn question(&self, account: &Arc<str>, question: &str) -> Answer<Option<Question>> {
        match self.questions.get() {
            Some(says) => says(Arc::clone(account), question.to_owned()).await,
            None => Ok(None),
        }
    }

    /// Somebody pressed a button. In a chat that is nobody's, nothing happens.
    pub(super) fn press(&self, everyone: &Everyone<'_>, press: &Press) -> Result<()> {
        let Some(account) = account_of(everyone, press.chat)?.filter(|_| self.has_questions()) else { return Ok(()) };
        if everyone.state(&account)? != State::Served {
            return Ok(());
        }
        let is_one_too_many = self.presses.often.take(Arc::clone(&account), everyone.now()).is_err();
        let too_many = if is_one_too_many { Some(words::too_many(everyone.language(&account)?)) } else { None };
        let (presses, work, waiting) = (Arc::clone(&self.presses), self.shared.kit.work.clone(), Waiting { press: press.clone(), too_many });
        everyone.after(move || {
            presses.waiting.lock().unwrap_or_else(PoisonError::into_inner).entry(account).or_default().push_back(waiting);
            work.soon(PRESSES);
        });
        Ok(())
    }

    async fn answer<F>(self: Arc<Self>, account: Arc<str>, Waiting { press, too_many }: Waiting, turn: Turn, pressed: Arc<impl Fn(Pressed) -> F + Send + Sync>)
    where
        F: Future<Output = Answer<Option<Answered>>> + Send,
    {
        let failed = |why: &dyn std::fmt::Display| self.shared.kit.log.warn("telegram.press-failed", &[("account", &format_args!("@{account}")), ("error", why)]);
        let answered = match too_many {
            Some(said) => Ok(Some(Answered { said: said.to_owned(), now: None })),
            None => {
                let theirs = Pressed { account: Arc::clone(&account), data: press.data.clone(), chat: press.chat };
                match topics::Press::read(&press.data) {
                    Some(topic) => self.answer_topic(theirs, topic).await,
                    None => pressed(theirs).await,
                }
            }
        };
        match answered {
            Ok(Some(Answered { said, now })) => {
                if let Err(failure) = self.bot.answer(&press, &said, now.as_ref().map(Question::words)).await {
                    failed(&failure);
                }
            }
            // It was no button of a question.
            Ok(None) => {}
            Err(refusal) => failed(&refusal),
        }
        drop(turn);
    }
}
