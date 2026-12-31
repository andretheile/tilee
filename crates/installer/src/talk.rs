//! What is said between the installer and the person at its page: a list of events, and the answer to the question that
//! stands open. The events are those that the ready server's program says ([`tilee_setup::Event`]). A question has `back` beside
//! it, which says whether a way leads from there back to the start, and these come from here:
//!
//!   {"type":"progress","text":…}          how far the step is that goes on
//!   {"type":"answer","to":…,"text":…}     what the person said to the question with this place in the list; without
//!                                         a text when it was a secret
//!   {"type":"end","code":…,"gone":…}      the end of a round, 0 when all went well; gone: there is no Tilee here any more;
//!                                         and "left":true when somebody left it before its end

use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::{oneshot, watch};

/// The conversation since the program was opened, one round at a time: setting up is one, each command another.
pub struct Talk {
    state: Mutex<State>,
    grown: watch::Sender<()>,
}

/// What a round is for: a command of the ready server's program with what stands behind it, "docker" for Docker alone, or
/// nothing for the setting up and, where that is done, the program's menu.
#[derive(Clone, Default, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct Task {
    #[serde(default)]
    pub does: String,
    #[serde(default)]
    pub with: Vec<String>,
}

struct State {
    german: bool,
    task: Task,
    round: u64,
    running: bool,
    events: Vec<Value>,
    open: Option<Open>,
    /// Somebody wants no more of this round.
    given_up: bool,
    /// When the page was heard last.
    heard: Instant,
    /// It said that it closes, with so many events of the round so far.
    left: Option<usize>,
    /// Its window was put aside, with so many events of the round so far.
    aside: Option<usize>,
}

/// How long the program stays when it hears nothing of the page and nothing is at work.
pub struct Patience {
    /// The page said that it closes, and would be there again at once if it were loaded anew.
    pub after_leaving: Duration,
    /// It may be in a sleeping tab.
    pub with_silence: Duration,
    /// Somebody is in the middle of a round.
    pub with_answers: Duration,
}

/// A question without an answer yet.
struct Open {
    place: usize,
    secret: bool,
    answer: oneshot::Sender<String>,
}

/// What the page has not seen yet.
#[derive(Serialize)]
pub struct News {
    #[serde(flatten)]
    pub task: Task,
    pub round: u64,
    pub running: bool,
    pub events: Vec<Value>,
}

impl Default for Talk {
    fn default() -> Self {
        let state = State {
            german: false,
            task: Task::default(),
            round: 0,
            running: false,
            events: Vec::new(),
            open: None,
            given_up: false,
            heard: Instant::now(),
            left: None,
            aside: None,
        };
        Self { state: Mutex::new(state), grown: watch::channel(()).0 }
    }
}

impl Talk {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Changes the conversation, and whoever waits for news looks again.
    fn change<T>(&self, change: impl FnOnce(&mut State) -> T) -> T {
        let changed = change(&mut self.state());
        self.grown.send_replace(());
        changed
    }

    /// The language that the person has chosen.
    pub fn german(&self) -> bool {
        self.state().german
    }

    pub fn is_running(&self) -> bool {
        self.state().running
    }

    /// Begins a round for this in this language, unless one goes on.
    pub fn begin(&self, german: bool, task: Task) -> bool {
        self.change(|state| {
            let begins = !state.running;
            if begins {
                (state.german, state.task) = (german, task);
                state.round += 1;
                (state.running, state.given_up) = (true, false);
                state.events.clear();
            }
            begins
        })
    }

    pub fn end(&self, code: i32, gone: bool) {
        self.change(|state| {
            state.running = false;
            state.open = None;
            let mut end = json!({ "type": "end", "code": code, "gone": gone });
            if state.given_up {
                end["left"] = true.into();
            }
            state.events.push(end);
        });
    }

    /// The last round took Tilee away from this computer, and none has begun since.
    pub fn is_gone(&self) -> bool {
        self.state().events.last().is_some_and(|last| last["type"] == "end" && last["gone"] == true)
    }

    pub fn tell(&self, event: impl Serialize) {
        self.change(|state| state.events.push(json!(event)));
    }

    /// Begins the next round in place of the one that somebody went back from; false when they want no more of it, which is
    /// its end.
    pub fn begin_anew(&self) -> bool {
        let (german, task) = {
            let mut state = self.state();
            if state.given_up {
                drop(state);
                self.end(0, false);
                return false;
            }
            state.running = false;
            (state.german, state.task.clone())
        };
        self.begin(german, task)
    }

    /// Asks and waits for the answer; nothing when the person wants to go back to the start, which a question can offer.
    pub async fn ask(&self, question: Value) -> Option<String> {
        let (answer, answered) = oneshot::channel();
        self.change(|state| {
            state.open = Some(Open { place: state.events.len(), secret: question["kind"] == "secret", answer });
            state.events.push(question);
        });
        answered.await.ok()
    }

    /// Goes back to the start from the question at this place, if that is the open one and offers it. The start itself
    /// begins anew only in another language. Whoever `leaves` wants no other round after that.
    pub fn goes_back(&self, round: u64, place: usize, german: bool, leaves: bool) -> bool {
        self.change(|state| {
            let back = state.events.get(place).filter(|_| state.round == round).and_then(|question| question["back"].as_bool());
            let offers = back.is_some_and(|back| back || leaves || german != state.german);
            // Whoever asks hears that by the other end, which is dropped here.
            let goes = state.open.take_if(|open| offers && open.place == place).is_some();
            if goes {
                (state.german, state.given_up) = (german, leaves);
            }
            goes
        })
    }

    /// Answers the question at this place of this round; false when that is no longer the open one.
    pub fn answer(&self, round: u64, place: usize, text: &str) -> bool {
        // One answer is one line of the program's input.
        let text: String = text.chars().filter(|c| !c.is_control()).collect();
        self.change(|state| {
            let is_open = state.round == round && state.open.as_ref().is_some_and(|open| open.place == place);
            let Some(open) = state.open.take_if(|_| is_open) else { return false };
            state.events.push(if open.secret { json!({ "type": "answer", "to": place }) } else { json!({ "type": "answer", "to": place, "text": text }) });
            open.answer.send(text).is_ok()
        })
    }

    /// What came after the first `seen` events of the round; waits for something for up to `patience`.
    pub async fn news(&self, round: u64, seen: usize, patience: Duration) -> News {
        let mut grown = self.grown.subscribe();
        let until = tokio::time::Instant::now() + patience;
        loop {
            grown.borrow_and_update();
            let news = self.news_now(round, seen);
            if news.round != round || !news.events.is_empty() || tokio::time::timeout_at(until, grown.changed()).await.is_err() {
                return news;
            }
        }
    }

    fn news_now(&self, round: u64, seen: usize) -> News {
        let mut state = self.state();
        state.heard = Instant::now();
        state.left = None;
        let seen = if state.round == round { seen } else { 0 };
        News { task: state.task.clone(), round: state.round, running: state.running, events: state.events.get(seen..).unwrap_or_default().to_vec() }
    }

    /// The page closes, or is loaded anew: then it is heard again at once.
    pub fn leaves(&self) {
        let mut state = self.state();
        state.heard = Instant::now();
        state.left = Some(state.events.len());
    }

    /// A page is about to open.
    pub fn is_awaited(&self) {
        let mut state = self.state();
        state.heard = Instant::now();
        (state.left, state.aside) = (None, None);
    }

    /// Somebody closes the window of the page. While something is at work it is only put aside, and stays in sight:
    /// `calls_back` says when it is needed again.
    pub fn goes_aside(&self) -> bool {
        let mut state = self.state();
        let is_at_work = state.running && state.open.is_none();
        if is_at_work {
            state.aside = Some(state.events.len());
        }
        is_at_work
    }

    /// Whether nobody is there any more and nothing is at work. Work goes on without somebody who watches, and what
    /// somebody has begun to answer waits longer for them than a page that just stands open.
    pub fn is_over(&self, patience: &Patience) -> bool {
        let state = self.state();
        let is_begun = state.open.as_ref().is_some_and(|open| open.place > 0 && state.events[open.place]["back"] != false);
        let patience = match state.left {
            _ if state.running && is_begun => patience.with_answers,
            Some(_) => patience.after_leaving,
            None => patience.with_silence,
        };
        (!state.running || state.open.is_some()) && state.heard.elapsed() > patience
    }

    /// Whether the page was closed, or its window put aside, while something was at work that has come to a question or
    /// its end since: then it has to open again. Said once. A page that closes may only be loaded anew, for so long.
    pub fn calls_back(&self, after: Duration) -> bool {
        let mut state = self.state();
        let has_news = |seen: Option<usize>| seen.is_some_and(|seen| seen < state.events.len()) && (!state.running || state.open.is_some());
        let calls = has_news(state.aside) || has_news(state.left) && state.heard.elapsed() > after;
        if calls {
            state.heard = Instant::now();
            (state.left, state.aside) = (None, None);
        }
        calls
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;

    const NOW: Duration = Duration::ZERO;

    #[tokio::test]
    async fn an_answer_goes_to_the_question_it_was_given_for() {
        let talk = Arc::new(Talk::default());
        assert!(talk.begin(false, Task::default()));
        assert!(!talk.begin(false, Task::default()), "one round at a time");
        talk.tell(json!({ "type": "say", "text": "Hello" }));
        let asking = tokio::spawn({
            let talk = talk.clone();
            async move { (talk.ask(json!({ "type": "question", "kind": "text" })).await, talk.ask(json!({ "type": "question", "kind": "secret" })).await) }
        });
        let news = talk.news(1, 1, Duration::from_secs(5)).await;
        assert_eq!((news.round, news.running, news.events.len()), (1, true, 1));
        assert!(!talk.answer(1, 0, "ann") && !talk.answer(2, 1, "ann"), "neither a sentence nor another round's question");
        assert!(talk.answer(1, 1, "an\nn"));
        let news = talk.news(1, 3, Duration::from_secs(5)).await;
        assert_eq!(news.events[0]["kind"], "secret");
        assert!(!talk.answer(1, 1, "again"), "a second press on the same button");
        assert!(talk.answer(1, 3, "sk-made-up"));
        assert_eq!(asking.await.unwrap(), (Some("ann".to_owned()), Some("sk-made-up".to_owned())));
        let all = talk.news(1, 0, NOW).await.events;
        assert_eq!(all[2], json!({ "type": "answer", "to": 1, "text": "ann" }));
        assert_eq!(all[4], json!({ "type": "answer", "to": 3 }), "a secret is not kept");
    }

    #[tokio::test]
    async fn the_start_itself_changes_with_the_language() {
        let talk = Arc::new(Talk::default());
        talk.begin(false, Task::default());
        let asking = tokio::spawn({
            let talk = talk.clone();
            async move { talk.ask(json!({ "type": "question", "kind": "choose", "back": false })).await }
        });
        talk.news(1, 0, Duration::from_secs(5)).await;
        assert!(!talk.goes_back(1, 0, false, false) && talk.goes_back(1, 0, true, false));
        assert_eq!(asking.await.unwrap(), None);
        talk.begin_anew();
        assert!(talk.german());
    }

    #[tokio::test]
    async fn a_question_that_offers_it_leads_back_to_the_start() {
        let talk = Arc::new(Talk::default());
        talk.begin(false, Task::default());
        let asks = |back: bool| {
            let talk = talk.clone();
            tokio::spawn(async move { talk.ask(json!({ "type": "question", "kind": "text", "back": back })).await })
        };
        let first = asks(false);
        talk.news(1, 0, Duration::from_secs(5)).await;
        assert!(!talk.goes_back(1, 0, false, false), "the start itself");
        assert!(talk.answer(1, 0, "4"));
        assert_eq!(first.await.unwrap().as_deref(), Some("4"));
        let second = asks(true);
        talk.news(1, 2, Duration::from_secs(5)).await;
        assert!(!talk.goes_back(1, 0, false, false) && !talk.goes_back(2, 2, false, false), "neither an answered question nor another round's");
        assert!(talk.goes_back(1, 2, false, false));
        assert_eq!(second.await.unwrap(), None);
        assert!(!talk.answer(1, 2, "ann"), "it is no longer open");
        talk.begin_anew();
        let news = talk.news(1, 3, NOW).await;
        assert_eq!((news.round, news.running, news.events.len()), (2, true, 0));
    }

    #[tokio::test]
    async fn whoever_leaves_a_round_gets_no_other_one() {
        let talk = Arc::new(Talk::default());
        let task = Task { does: "invite".to_owned(), with: vec!["ann".to_owned()] };
        talk.begin(false, task.clone());
        let asking = tokio::spawn({
            let talk = talk.clone();
            async move { talk.ask(json!({ "type": "question", "kind": "text", "back": false })).await }
        });
        talk.news(1, 0, Duration::from_secs(5)).await;
        assert!(talk.goes_back(1, 0, false, true), "from the first question too");
        assert_eq!(asking.await.unwrap(), None);
        assert!(!talk.begin_anew());
        let news = talk.news(1, 1, NOW).await;
        assert_eq!((news.round, news.running, &news.events[..]), (1, false, &[json!({ "type": "end", "code": 0, "gone": false, "left": true })][..]));
        assert_eq!(news.task, task);
        assert!(talk.begin(false, Task::default()));
        talk.end(0, false);
        assert_eq!(talk.news(2, 0, NOW).await.events, [json!({ "type": "end", "code": 0, "gone": false })]);
    }

    #[tokio::test]
    async fn a_page_from_before_gets_the_whole_new_round() {
        let talk = Talk::default();
        talk.begin(false, Task::default());
        talk.tell(json!({ "type": "say", "text": "one" }));
        talk.end(1, false);
        assert!(talk.begin(false, Task::default()));
        talk.tell(json!({ "type": "say", "text": "two" }));
        let news = talk.news(1, 2, Duration::from_secs(5)).await;
        assert_eq!((news.round, news.events), (2, vec![json!({ "type": "say", "text": "two" })]));
    }

    #[tokio::test]
    async fn it_is_over_once_the_page_is_gone_and_nothing_is_at_work() {
        let long = Duration::from_secs(600);
        let gone = Patience { after_leaving: NOW, with_silence: long, with_answers: long };
        let talk = Arc::new(Talk::default());
        assert!(!talk.is_over(&gone));
        talk.leaves();
        assert!(talk.is_over(&gone));
        talk.news(0, 0, NOW).await;
        assert!(!talk.is_over(&gone), "it was only loaded anew");
        talk.begin(false, Task::default());
        talk.leaves();
        assert!(!talk.is_over(&gone), "work goes on");

        // The first question is where it begins anyway; whoever has answered one finds the next one waiting.
        let asks = |back: bool| {
            let talk = talk.clone();
            tokio::spawn(async move { talk.ask(json!({ "type": "question", "kind": "text", "back": back })).await })
        };
        let first = asks(false);
        talk.news(1, 0, long).await;
        talk.leaves();
        assert!(talk.is_over(&gone));
        talk.answer(1, 0, "ann");
        first.await.unwrap();
        let _second = asks(true);
        talk.news(1, 2, long).await;
        talk.leaves();
        assert!(!talk.is_over(&gone));
        assert!(talk.is_over(&Patience { with_answers: NOW, ..gone }));
        talk.end(0, false);
        assert!(talk.is_over(&gone));
    }

    /// Somebody closed the page too early: it opens again once there is something to see or to answer.
    #[test]
    fn a_page_that_was_closed_is_called_back_when_it_is_needed() {
        let talk = Talk::default();
        talk.begin(false, Task::default());
        talk.tell(json!({ "type": "step", "text": "Installing Docker" }));
        assert!(!talk.calls_back(NOW), "it is open");
        talk.leaves();
        talk.tell(json!({ "type": "done" }));
        assert!(!talk.calls_back(NOW), "work goes on");
        talk.end(0, false);
        assert!(talk.calls_back(NOW));
        assert!(!talk.calls_back(NOW), "once");
        talk.leaves();
        assert!(!talk.calls_back(NOW), "whoever closes it at the end has seen that");
    }

    /// The page in a window that was put aside goes on listening, unlike one that was closed.
    #[tokio::test]
    async fn a_window_goes_aside_while_something_is_at_work_and_comes_back() {
        let talk = Arc::new(Talk::default());
        assert!(!talk.goes_aside(), "there is nothing to wait for");
        talk.begin(false, Task::default());
        assert!(talk.goes_aside());
        talk.tell(json!({ "type": "step", "text": "Installing Docker" }));
        talk.news(1, 0, NOW).await;
        assert!(!talk.calls_back(NOW), "work goes on");
        let asks = tokio::spawn({
            let talk = talk.clone();
            async move { talk.ask(json!({ "type": "question", "kind": "text", "back": true })).await }
        });
        talk.news(1, 1, Duration::from_secs(600)).await;
        assert!(talk.calls_back(Duration::from_secs(600)));
        assert!(!talk.calls_back(NOW), "once");
        assert!(!talk.goes_aside(), "it is the person's turn, so closing closes");
        talk.answer(1, 1, "ann");
        asks.await.unwrap();
        assert!(talk.goes_aside());
        talk.is_awaited();
        talk.end(0, false);
        assert!(!talk.calls_back(NOW), "somebody has opened it again meanwhile");
    }
}
