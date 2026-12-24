//! What people and routines have their agents do, and what comes of it: conversations, what was said in them, and runs.
//!
//! An account has one run of the assistant and one of the builder at a time; what is asked for meanwhile waits for its
//! turn. All of it is among what the account keeps, so every function here is called within a look at the account or a
//! change of it, and is a part of that:
//!
//! ```
//! # use std::sync::Arc;
//! # use tilee_boards::{Boards, View};
//! # use tilee_chat::{Chat, NoAgent, Routine};
//! # use tilee_kit::{Answer, Kit};
//! async fn water(kit: &Arc<Kit>, boards: Boards, chat: Chat) -> Answer<()> {
//!     let board = boards.board("anna", View::Draft).await?;
//!     let change = kit.change("anna", move |own| {
//!         let routine = Routine { id: "r1".into(), title: "Plants".into(), prompt: "Which plants need water?".into(), quiet: false };
//!         match chat.start(own, &board, routine)? {
//!             Ok(run) => { /* own.put(…): the routine's record says that run.id does it */ }
//!             Err(NoAgent::Paused(_)) => { /* the routine is skipped */ }
//!             Err(other) => return Err(other.into()),
//!         }
//!         Ok(())
//!     });
//!     change.await
//! }
//! ```
//!
//! Whoever wants to know how a run ended hears [`Ended`].

mod agents;
mod asked;
mod commands;
mod conversation;
mod ending;
mod going;
mod heard;
mod message;
mod routes;
mod run;
mod settings;
mod tile_chats;
mod told;
mod turns;

use std::sync::{Arc, OnceLock};
use std::time::Duration;

use axum::http::StatusCode;
use serde_json::{Value, json};
use tilee_boards::{Board, Boards};
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Account, Answer, Deleting, Everyone, Kit, Own, Refusal, Routes, Time};
use tilee_rules::internet::Level;
use tilee_rules::names::TileName;
use tilee_rules::said::Sentence;
use tilee_rules::say;
use tilee_storage::{Json, Posted};
use tilee_workspaces::{Arrived, Left, Workspaces};
use tokio::sync::OnceCell;
use tokio::time::sleep;

use agents::SignIns;
use commands::Command;
use ending::End;
use going::{Going, Its};
use message::Message;
use run::{Kept, Underway};

pub use agents::NoAgent;
pub use asked::{Report, Writer};
pub use conversation::{Conversation, NoConversation};
pub use message::Notice;
pub use run::{ErrorKind, Internet, Origin, RoutineRef, Run, RunError, Status};
pub use told::Settled;

/// The chat of every account. Clones are the same one.
#[derive(Clone)]
pub struct Chat {
    kit: Arc<Kit>,
    workspaces: Workspaces,
    boards: Boards,
    asks: Arc<Asks>,
    going: Arc<Going>,
    /// Whether the runs that went when the hub stopped are among those that go.
    taken_up: Arc<OnceCell<()>>,
    signing: Arc<SignIns>,
}

/// What the chat asks the areas that build on it.
#[derive(Default)]
struct Asks {
    routines: OnceLock<Box<AsksRoutines>>,
    settled: OnceLock<Box<AsksSettled>>,
}

type AsksRoutines = dyn Fn(&Account<'_>, &str) -> Answer<Option<Standing>> + Send + Sync;
type AsksSettled = dyn Fn(&Everyone<'_>, &str, &SettledSince) -> Answer<Vec<Settled>> + Send + Sync;

/// How a routine stands.
#[derive(Clone, Debug, Default)]
pub struct Standing {
    /// The tile of the account that it belongs to. It answers in the chat about that, if there is one, and in the board's
    /// otherwise.
    pub tile: Option<TileName>,
    /// It goes through the notes of all, and suggests what to tidy.
    pub tidies: bool,
    /// The level of internet that its person allowed it; `None` for the one that all routines have.
    pub internet: Option<Level>,
}

/// Which questions to other people are asked for: of those that were settled after a moment, the newest.
#[derive(Clone, Debug)]
pub struct SettledSince {
    pub since: Time,
    /// Those about these tiles of the account; `None` for all.
    pub tiles: Option<Vec<TileName>>,
    pub most: usize,
}

/// A routine to be done now.
#[derive(Clone, Debug)]
pub struct Routine {
    pub id: String,
    pub title: String,
    /// All that the agent is asked for.
    pub prompt: String,
    /// It may end without a word, and does not say why it did not end well.
    pub quiet: bool,
}

/// News: a run is over, or will never begin.
#[derive(Clone, Debug)]
pub struct Ended {
    pub account: Arc<str>,
    pub run: Run,
    /// What it left in its conversation.
    pub answer: Option<String>,
    /// What stands there of why it did not end well.
    pub failure: Option<String>,
}

/// How many runs wait for one agent's turn at the most.
const WAITING: usize = 5;
/// A run of which nothing was heard for this long is given up.
const SILENT: Duration = Duration::from_secs(5 * 60);
/// How long the end of a run may still take that the workspace could not stop: mostly it had just ended.
const ENDING: Duration = Duration::from_secs(5);

/// What a person sends.
struct Post {
    conversation: Conversation,
    text: String,
    /// What whoever sends it named it, so that it is taken once.
    key: Option<String>,
    /// Who sends it for a page account.
    sent_by: Option<String>,
}

/// What came of that.
enum Taken {
    /// The hub answered it itself, or it was taken before, and this is what came of it.
    Answered(Value),
    Now {
        message: Box<Message>,
        run: String,
    },
}

impl Chat {
    #[must_use]
    pub fn new(kit: &Arc<Kit>, workspaces: &Workspaces, boards: &Boards) -> Self {
        let chat = Self {
            kit: Arc::clone(kit),
            workspaces: workspaces.clone(),
            boards: boards.clone(),
            asks: Arc::default(),
            going: Arc::default(),
            taken_up: Arc::default(),
            signing: Arc::default(),
        };
        let goes_on = chat.clone();
        kit.on(move |Arrived { account, .. }: &Arrived| {
            let (chat, account) = (goes_on.clone(), Arc::clone(account));
            goes_on.kit.work.begin(async move { chat.go_on(&account).await });
        });
        let loses = chat.clone();
        kit.on(move |Left { account }: &Left| loses.loses_sign_in(account));
        let (going, signing) = (Arc::clone(&chat.going), Arc::clone(&chat.signing));
        kit.on(move |Deleting { account }: &Deleting| {
            going.forget(account);
            signing.forget(account);
        });
        let looks = chat.clone();
        kit.work.every("runs", Duration::from_secs(15), move || {
            let chat = looks.clone();
            async move { chat.give_up_the_silent().await }
        });
        chat
    }

    /// What pages and runners ask of the chat. A hub without accounts has no workspaces, and so no chat.
    pub fn routes(&self) -> Routes {
        if self.kit.settings.is_local() { Routes::new() } else { routes::of(self) }
    }

    /// Says once how the chat learns how a routine stands, by its id. It asks when it needs that and keeps nothing of it.
    pub fn asks_routines(&self, how: impl Fn(&Account<'_>, &str) -> Answer<Option<Standing>> + Send + Sync + 'static) {
        _ = self.asks.routines.set(Box::new(how));
    }

    /// Says once how the chat learns what came of the questions that an account asked other people, the newest first.
    pub fn asks_settled(&self, how: impl Fn(&Everyone<'_>, &str, &SettledSince) -> Answer<Vec<Settled>> + Send + Sync + 'static) {
        _ = self.asks.settled.set(Box::new(how));
    }

    /// Has the assistant do a routine, as soon as no other run of it is in the way; or says why no agent can now. `board`
    /// is the account's draft, as it was just before.
    pub fn start(&self, own: &Own<'_>, board: &Board, routine: Routine) -> Answer<Result<Run, NoAgent>> {
        let agent = match agents::for_routine(own)? {
            Ok(agent) => agent,
            Err(why) => return Ok(Err(why)),
        };
        let Routine { id, title, prompt, quiet } = routine;
        let conversation = match self.standing(own, &id)?.and_then(|standing| standing.tile) {
            Some(tile) => tile_chats::about(own, board, &tile)?,
            None => Conversation::Assistant,
        };
        let kept = Kept::doing(RoutineRef { id, title }, prompt, quiet, conversation, agent.as_str(), own.now());
        own.keep_run(Some(&Json::of(&kept)?), &[])?;
        let (chat, account, run): (_, Arc<str>, _) = (self.clone(), own.id().into(), kept.run.id.clone());
        own.after(move || {
            let kit = Arc::clone(&chat.kit);
            kit.work.begin(async move {
                if let Err(refusal) = chat.comes(&account, run).await {
                    chat.kit.log.warn("run-not-shown", &[("error", &refusal)]);
                }
            });
        });
        Ok(Ok(kept.run))
    }

    /// The runs of the account that wait or go, the first asked for first.
    pub fn underway(&self, own: &Account<'_>) -> Answer<Vec<Run>> {
        Ok(Underway::of(own)?.into_iter().collect())
    }

    /// Ends a run that waits or goes; `None` when none with this id does. One that the workspace has is stopped there: it
    /// still goes in what this gives back, and is over once the workspace says so.
    pub fn stop(&self, own: &Own<'_>, run: &str) -> Answer<Option<Run>> {
        let Some((kept, _)) = Underway::of(own)?.take(run) else { return Ok(None) };
        let is_there = self.going.was_sent(run);
        if is_there && self.workspaces.is_there(own.id()) {
            let (chat, account, run) = (self.clone(), own.id().to_owned(), run.to_owned());
            own.after(move || {
                let kit = Arc::clone(&chat.kit);
                kit.work.stay(async move { chat.stop_there(&account, &run).await });
            });
            return Ok(Some(kept.run));
        }
        let why = if is_there { say!("chat.stopped_offline") } else { say!("chat.cancelled_before") };
        self.end(own, kept, Some(RunError::new(ErrorKind::Cancelled, why)), End::default()).map(Some)
    }

    /// Ends a run that still waits for its turn, as what it is to do may not be done any longer.
    pub fn withdraw(&self, own: &Own<'_>, run: &str, why: Sentence) -> Answer<()> {
        if let Some((kept, _)) = Underway::of(own)?.take(run).filter(|(kept, _)| kept.run.status == Status::Queued) {
            self.end(own, kept, Some(RunError::new(ErrorKind::Cancelled, why)), End::default())?;
        }
        Ok(())
    }

    /// A run as it stands once it went, or was found to wait. For whoever asks after the change in which it was started.
    pub async fn stands(&self, account: &Arc<str>, run: String) -> Answer<Run> {
        self.go_on(account).await;
        self.kit.look(account, move |own| own.run(&run)?.map_or_else(|| Err(routes::gone(own, &run)?), |kept| run::shown(&kept))).await
    }

    /// Says something about a run in its conversation in the hub's own name.
    pub fn notice_of(&self, own: &Own<'_>, run: &Run, about: Notice, sentence: Sentence) -> Answer<()> {
        self.say(own, None, &[Message::about(run, about, sentence, own.now())])
    }

    /// Says something in a conversation in the hub's own name.
    pub fn notice(&self, own: &Own<'_>, conversation: Conversation, about: Notice, sentence: Sentence) -> Answer<()> {
        self.say(own, None, &[Message::notice(conversation, about, sentence, own.now())])
    }

    /// Has the workspace stop a run.
    async fn stop_there(&self, account: &str, run: &str) {
        let is_stopped = match self.workspaces.ask(account, turns::stop(run)).await {
            Ok(asked) => {
                let outcome = asked.outcome().await;
                outcome.ok && !outcome.timed_out
            }
            Err(_) => false,
        };
        if !is_stopped {
            sleep(ENDING).await;
            self.give_up(account, run, RunError::new(ErrorKind::Cancelled, say!("chat.stopped"))).await;
        }
    }

    /// Ends a run that still goes, whatever its agent does.
    async fn give_up(&self, account: &str, run: &str, why: RunError) {
        self.with_going(account, run, move |chat, own, kept| chat.end(own, kept, Some(why), End::default()).map(drop)).await;
    }

    async fn give_up_the_silent(&self) -> Answer<()> {
        self.take_up().await?;
        let limit = self.kit.tuning.wait("run", SILENT);
        for (account, run) in self.going.silent_since(self.kit.clock.now() - limit) {
            // Whatever the agent still does there is waited for no longer.
            self.workspaces.tell(&account, turns::stop(&run));
            let minutes = limit.as_secs().div_ceil(60);
            self.give_up(&account, &run, RunError::new(ErrorKind::Timeout, say!("chat.stale", n = minutes))).await;
        }
        Ok(())
    }

    /// Makes sure that the runs are known which went when the hub stopped, as their agents went on. To be asked before a
    /// workspace says something of one, or an agent comes with a token.
    async fn take_up(&self) -> Answer<()> {
        let takes = async || {
            for found in self.kit.runs_underway().await? {
                let (going, account) = (Arc::clone(&self.going), Arc::<str>::from(found.account));
                let look = self.kit.look(&Arc::clone(&account), move |own| {
                    for kept in Underway::of(own)?.going() {
                        let its = Its { account: Arc::clone(&account), run: kept.run.id.as_str().into(), kind: kept.kind() };
                        going.went_on(its, kept.token.unwrap_or_default(), own.now());
                    }
                    Ok(())
                });
                look.await?;
            }
            Ok(())
        };
        self.taken_up.get_or_try_init(takes).await.copied()
    }

    /// A new run goes at once if its turn has come, and otherwise the pages hear that it waits. The answer is how it stands
    /// then.
    async fn comes(&self, account: &Arc<str>, run: String) -> Answer<Run> {
        let run = self.stands(account, run).await?;
        if run.status == Status::Queued {
            let (live, waits) = (self.kit.live.clone(), run.clone());
            let look = self.kit.look(account, move |own| {
                live.tell(&Topic::Account(own.id().into()), &run_event(own, &waits)?);
                Ok(())
            });
            look.await?;
        }
        Ok(run)
    }

    /// Takes a person's message, to be answered as soon as it is its turn. A command of the hub's is answered at once, also
    /// while the workspace is away.
    fn post(&self, own: &Own<'_>, Post { conversation, text, key, sent_by }: Post) -> Answer<Taken> {
        self.is_there(own, &conversation)?;
        if let Some(command) = Command::of(&text) {
            let message = Message::by_person(conversation, text, None, own.now());
            if let Posted::Taken(taken) = own.post(&Json::of(&message)?, key.as_deref(), None, "")? {
                return routes::taken_before(&taken).map(Taken::Answered);
            }
            self.show(own, &json!({ "conversation": message.conversation, "message": message }));
            let notice = self.obeys(own, &message.conversation, &command)?;
            return Ok(Taken::Answered(json!({ "message": message, "notice": notice, "run": null })));
        }
        if !self.workspaces.is_there(own.id()) {
            return Err(Refusal::workspace_offline());
        }
        let agent = agents::for_chat(own)??;
        if Underway::of(own)?.waiting_in(conversation.mode()) >= WAITING {
            let full = format!("{WAITING} messages are already waiting; send this one when the agent has caught up");
            return Err(Refusal::new(StatusCode::TOO_MANY_REQUESTS, "queue_full", full));
        }
        let run = run::new_id();
        let message = Message::by_person(conversation, text, Some(run.clone()), own.now());
        let kept = Kept::answering(&message, run, agent.as_str(), sent_by);
        if let Posted::Taken(taken) = own.post(&Json::of(&message)?, key.as_deref(), Some(&Json::of(&kept)?), &new_session())? {
            return routes::taken_before(&taken).map(Taken::Answered);
        }
        self.show(own, &json!({ "conversation": message.conversation, "message": message }));
        Ok(Taken::Now { message: Box::new(message), run: kept.run.id })
    }

    /// The next run of the conversation knows nothing of what was said before, which stays. The answer is the message
    /// that says so.
    fn start_anew(&self, own: &Own<'_>, conversation: Conversation) -> Answer<Json> {
        self.is_there(own, &conversation)?;
        let divider = Message::notice(conversation, Notice::Conversation, say!("chat.new_conversation"), own.now());
        let stands = own.new_session(&new_session(), Json::of(&divider)?)?;
        // Asked for twice, there is one.
        if stands.read::<Message>()?.id == divider.id {
            self.show(own, &json!({ "conversation": divider.conversation, "message": divider }));
        }
        Ok(stands)
    }

    /// Writes what became of a run, and what is said with that.
    fn say(&self, own: &Own<'_>, kept: Option<&Kept>, messages: &[Message]) -> Answer<()> {
        let texts = messages.iter().map(Json::of).collect::<Result<Vec<_>, _>>()?;
        own.keep_run(kept.map(Json::of).transpose()?.as_ref(), &texts)?;
        for message in messages {
            self.show(own, &json!({ "conversation": message.conversation, "message": message }));
        }
        Ok(())
    }

    /// Shows the account's pages how a run stands now, and how many wait.
    fn show_run(&self, own: &Own<'_>, run: &Run) -> Answer<()> {
        self.tell(own, run_event(own, run)?);
        Ok(())
    }

    fn show(&self, own: &Own<'_>, what: &Value) {
        self.tell(own, Event::new("chat", what));
    }

    fn tell(&self, own: &Own<'_>, event: Event) {
        let (live, pages) = (self.kit.live.clone(), Topic::Account(own.id().into()));
        own.after(move || live.tell(&pages, &event));
    }
}

fn run_event(own: &Account<'_>, run: &Run) -> Answer<Event> {
    let mut event = json!(Underway::of(own)?.shown(&run.conversation));
    event["conversation"] = json!(run.conversation);
    event["run"] = json!(run);
    Ok(Event::new("chat", &event))
}

/// A name for a new agent session.
fn new_session() -> String {
    format!("cv_{}", tilee_kit::secrets::random::<12>())
}
