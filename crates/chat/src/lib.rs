//! What people and routines have their agents do, and what comes of it: conversations, what was said in them, and runs.
//!
//! An account has one run of the assistant and one of the builder at a time; what is asked for meanwhile waits for its
//! turn. All of it is among what the account keeps, so every function here is called within a look at the account or a
//! change of it, and is a part of that:
//!
//! ```
//! # use std::sync::Arc;
//! # use tilee_chat::{Chat, NoAgent, Routine};
//! # use tilee_kit::{Answer, Kit};
//! async fn water(kit: &Arc<Kit>, chat: Chat) -> Answer<()> {
//!     let change = kit.change("anna", move |own| {
//!         let routine = Routine { id: "r1".into(), title: "Plants".into(), prompt: "Which plants need water?".into(), quiet: false, tile: None };
//!         match chat.start(own, routine)? {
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
mod conversation;
mod message;
mod routes;
mod run;
mod tile_chats;

use std::sync::Arc;

use axum::http::StatusCode;
use serde_json::{Value, json};
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Account, Answer, Kit, Own, Refusal, Routes};
use tilee_rules::names::TileName;
use tilee_rules::said::Sentence;
use tilee_rules::say;
use tilee_storage::{Json, Posted};

use message::Message;
use run::{Kept, Underway};
use tile_chats::TileChat;

pub use agents::NoAgent;
pub use conversation::{Conversation, NoConversation};
pub use message::Notice;
pub use run::{ErrorKind, Internet, Origin, RoutineRef, Run, RunError, Status};

/// The chat of every account. Clones are the same one.
#[derive(Clone)]
pub struct Chat {
    kit: Arc<Kit>,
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
    /// The tile it belongs to: it answers in the chat about that, if there is one, and in the board's otherwise.
    pub tile: Option<TileName>,
}

/// News: a run is over, or will never begin.
#[derive(Clone, Debug)]
pub struct Ended {
    pub account: Arc<str>,
    pub run: Run,
}

/// How many runs wait for one agent's turn at the most.
const WAITING: usize = 5;

/// What a person sends.
struct Post {
    conversation: Conversation,
    text: String,
    /// What whoever sends it named it, so that it is taken once.
    key: Option<String>,
    /// Who sends it for a page account.
    sent_by: Option<String>,
}

impl Chat {
    #[must_use]
    pub fn new(kit: &Arc<Kit>) -> Self {
        Self { kit: Arc::clone(kit) }
    }

    pub fn routes(&self) -> Routes {
        routes::of(self)
    }

    /// Has the assistant do a routine, as soon as no other run of it is in the way; or says why no agent can now.
    pub fn start(&self, own: &Own<'_>, routine: Routine) -> Answer<Result<Run, NoAgent>> {
        let agent = match agents::for_routine(own)? {
            Ok(agent) => agent,
            Err(why) => return Ok(Err(why)),
        };
        let Routine { id, title, prompt, quiet, tile } = routine;
        let conversation = match tile {
            Some(tile) if own.get::<TileChat>(&tile)?.is_some() => Conversation::Tile(tile),
            _ => Conversation::Assistant,
        };
        let kept = Kept::doing(RoutineRef { id, title }, prompt, quiet, conversation, agent.as_str(), own.now());
        own.keep_run(Some(&Json::of(&kept)?), &[])?;
        self.show_run(own, &kept.run)?;
        Ok(Ok(kept.run))
    }

    /// The runs of the account that wait or go, the first asked for first.
    pub fn underway(&self, own: &Account<'_>) -> Answer<Vec<Run>> {
        Ok(Underway::of(own)?.into_iter().collect())
    }

    /// Ends a run that waits for its turn, which says so in its conversation; `None` when none with this id does.
    pub fn stop(&self, own: &Own<'_>, run: &str) -> Answer<Option<Run>> {
        let Some(mut kept) = Underway::of(own)?.take(run).filter(|kept| kept.run.status == Status::Queued) else { return Ok(None) };
        let why = say!("chat.cancelled_before");
        let said = (!kept.quiet).then(|| Message::about(&kept.run, Notice::Cancelled, why.clone(), own.now()));
        kept.run = Run { status: Status::Cancelled, ended_at: Some(own.now()), error: Some(RunError::new(ErrorKind::Cancelled, why)), ..kept.run };
        self.say(own, Some(&kept), said.as_slice())?;
        self.show_run(own, &kept.run)?;
        let (kit, news) = (Arc::clone(&self.kit), Ended { account: own.id().into(), run: kept.run.clone() });
        own.after(move || kit.tell(&news));
        Ok(Some(kept.run))
    }

    /// Says something in a conversation in the hub's own name.
    pub fn notice(&self, own: &Own<'_>, conversation: Conversation, about: Notice, sentence: Sentence) -> Answer<()> {
        self.say(own, None, &[Message::notice(conversation, about, sentence, own.now())])
    }

    /// Takes a person's message, to be answered as soon as it is its turn. The answer is what the page gets: the
    /// message and its run, or for one that was taken before what came of it.
    fn post(&self, own: &Own<'_>, Post { conversation, text, key, sent_by }: Post) -> Answer<Value> {
        self.is_there(own, &conversation)?;
        let agent = agents::for_chat(own)??;
        if Underway::of(own)?.waiting_in(conversation.mode()) >= WAITING {
            let full = format!("{WAITING} messages are already waiting; send this one when the agent has caught up");
            return Err(Refusal::new(StatusCode::TOO_MANY_REQUESTS, "queue_full", full));
        }
        let run = run::new_id();
        let message = Message::by_person(conversation, text, run.clone(), own.now());
        let kept = Kept::answering(&message, run, agent.as_str(), sent_by);
        if let Posted::Taken(taken) = own.post(&Json::of(&message)?, key.as_deref(), Some(&Json::of(&kept)?), &new_session())? {
            return routes::taken_before(&taken);
        }
        let answer = json!({ "message": message, "run": kept.run });
        self.show(own, &json!({ "conversation": message.conversation, "message": message }));
        self.show_run(own, &kept.run)?;
        Ok(answer)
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

    /// Refuses the chat about a tile that has none.
    fn is_there(&self, own: &Account<'_>, conversation: &Conversation) -> Answer<()> {
        match conversation {
            Conversation::Tile(tile) if own.get::<TileChat>(tile)?.is_none() => {
                Err(Refusal::missing("unknown_tile_chat", "there is no tile chat of yours for this tile; open one first"))
            }
            _ => Ok(()),
        }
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
        let mut event = json!(Underway::of(own)?.shown(&run.conversation));
        event["conversation"] = json!(run.conversation);
        event["run"] = json!(run);
        self.show(own, &event);
        Ok(())
    }

    fn show(&self, own: &Own<'_>, what: &Value) {
        let (live, pages, event) = (self.kit.live.clone(), Topic::Account(own.id().into()), Event::new("chat", what));
        own.after(move || live.tell(&pages, &event));
    }
}

/// A name for a new agent session.
fn new_session() -> String {
    format!("cv_{}", tilee_kit::secrets::random::<12>())
}
