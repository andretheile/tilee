//! Messages that people send, from the page and from elsewhere.

use std::sync::Arc;
use std::time::Duration;

use axum::http::StatusCode;
use serde_json::json;
use tilee_channels::Channel;
use tilee_kit::{Answer, Own, Refusal};
use tilee_rules::names::TileName;
use tilee_storage::{Json, Taken};
use tilee_workspaces::Why;
use tokio::sync::oneshot::Receiver;
use tokio::time::timeout;

use crate::agents;
use crate::commands::Command;
use crate::conversation::Conversation;
use crate::files::Preview;
use crate::message::Message;
use crate::run::{self, Kept, Run, Underway, shown};
use crate::{Chat, Wrote, new_session};

/// How many runs wait for one agent's turn at the most.
const WAITING: usize = 5;
/// The code with which a workspace refuses that is not there, whether it sleeps or not.
const OFFLINE: &str = "workspace_offline";

/// What a person says to their assistant from elsewhere than their page.
#[derive(Clone, Debug)]
pub struct Coming {
    /// How long it may wait for a workspace that sleeps, for whoever has to answer in time. It is refused then as
    /// `workspace_waking`, and nothing of it is kept.
    pub waits: Option<Duration>,
    pub text: String,
    /// Another one for each message, and the same when it comes again.
    pub key: String,
    /// The chat about this tile that it is for; `None` for the one about the whole board.
    pub tile: Option<TileName>,
    pub through: Through,
}

/// What a message comes through.
#[derive(Clone, Debug)]
pub enum Through {
    /// An app that the person let in, by its name.
    App(String),
    /// The person's chat with the server's bot, or another way to them.
    Channel(Channel),
}

/// What came of it.
#[derive(Clone, Debug)]
pub enum Took {
    /// This run answers it.
    Run(Box<Run>),
    /// It was a command of the hub's own, which answered this.
    Answer(String),
}

/// A message, as whoever takes it from its person passes it on.
#[derive(Clone)]
pub(crate) struct Post {
    pub conversation: Conversation,
    /// It may be empty when files come with it.
    pub text: String,
    pub files: Brought,
    /// What whoever sends it named it, so that it is taken once.
    pub key: Option<String>,
    /// Who sends it for a page account.
    pub sent_by: Option<String>,
    pub through: Option<Through>,
}

/// The files that come with a message.
#[derive(Clone, Default)]
pub(crate) struct Brought {
    /// Their ids, and the previews that a page made of pictures.
    pub files: Vec<(String, Option<Preview>)>,
    /// Why none can come.
    pub refused: Option<Refusal>,
}

/// A message that is kept, and what answers it.
pub(crate) struct Received {
    pub message: Json,
    pub by: By,
}

pub(crate) enum By {
    /// The hub itself, with this notice.
    Hub(Json),
    /// A new run, as it stands once it went if its turn has come.
    New(Receiver<Answer<Run>>),
    /// This run, which was there when the message came once more.
    Before(Box<Run>),
}

impl Chat {
    /// Takes what a person says to their assistant from elsewhere than their page. It is refused by the same codes as on the
    /// page, such as `workspace_offline`. A key that was taken before has what came of that.
    pub async fn takes(&self, account: &Arc<str>, Coming { waits, text, key, tile, through }: Coming) -> Answer<Took> {
        let conversation = tile.map_or(Conversation::Assistant, Conversation::Tile);
        let post = Post { conversation, text, files: Brought::default(), key: Some(key), sent_by: None, through: Some(through) };
        let receives = || {
            let (chat, post) = (self.clone(), post.clone());
            // It is never for the builder.
            self.kit.change(account, move |own| chat.receives(own, post, true))
        };
        let received = self.once_awake(account, waits, receives).await?;
        Ok(match received.by.stands().await? {
            Ok(run) => Took::Run(Box::new(run)),
            Err(notice) => Took::Answer(notice.read::<Message>()?.text),
        })
    }

    /// Has `receives` take a message, once more when the workspace slept and is there now.
    pub(crate) async fn once_awake<F: Future<Output = Answer<Received>>>(&self, account: &str, waits: Option<Duration>, receives: impl Fn() -> F) -> Answer<Received> {
        let offline = match receives().await {
            Err(refusal) if refusal.code() == OFFLINE => refusal,
            other => return other,
        };
        let is_there = timeout(waits.unwrap_or(Duration::MAX), self.workspaces.wake(account, Why::Chat)).await.unwrap_or(false);
        if is_there {
            receives().await
        } else if waits.is_some() && self.workspaces.is_waking(account) {
            Err(Refusal::conflict("workspace_waking", "the workspace is waking up; try again in a moment"))
        } else {
            Err(offline)
        }
    }

    /// Takes a person's message, to be answered as soon as it is its turn. A command of the hub's is answered at once, also
    /// while the workspace is away.
    pub(crate) fn receives(&self, own: &Own<'_>, Post { conversation, text, files, key, sent_by, through }: Post, has_builder: bool) -> Answer<Received> {
        // Sent again, as whoever sent it did not hear what came of it.
        if let Some(taken) = key.as_deref().map(|key| own.taken(key)).transpose()?.flatten() {
            return before(taken);
        }
        if let Some(refused) = files.refused {
            return Err(refused);
        }
        let attachments = self.files.unsent(own, files.files)?;
        self.may_write(own, &conversation, has_builder)?;
        self.is_news(own, Wrote { account: own.id().into() });
        let command = Command::of(&text);
        if command.is_some() && !attachments.is_empty() {
            return Err(Command::takes_no_files());
        }
        let of = |conversation, text, run: Option<&str>| {
            let mut message = Message::by_person(conversation, text, run.map(str::to_owned), own.now());
            match through {
                Some(Through::App(name)) => message.app = Some(name),
                Some(Through::Channel(channel)) => message.channel = Some(channel),
                None => {}
            }
            message.attachments = attachments;
            message
        };
        if let Some(command) = command {
            let message = of(conversation, text, None);
            let kept = Json::of(&message)?;
            own.post(&kept, key.as_deref(), None, "")?;
            self.show(own, &json!({ "conversation": message.conversation, "message": message }));
            let notice = self.obeys(own, &message.conversation, &command)?;
            return Ok(Received { message: kept, by: By::Hub(Json::of(&notice)?) });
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
        let message = of(conversation, text, Some(&run));
        let kept = Json::of(&message)?;
        own.post(&kept, key.as_deref(), Some(&Json::of(&Kept::answering(&message, run.clone(), agent.as_str(), sent_by))?), &new_session())?;
        self.files.go_with(own, &message.attachments, &message.id)?;
        self.show(own, &json!({ "conversation": message.conversation, "message": message }));
        Ok(Received { message: kept, by: By::New(self.will_go(own, run)) })
    }

    /// Refuses a conversation that the account does not have, or whose person has no builder.
    pub(crate) fn may_write(&self, own: &Own<'_>, conversation: &Conversation, has_builder: bool) -> Answer<()> {
        if *conversation == Conversation::Builder && !has_builder {
            let off = "the builder is switched off for this account by an administrator of this server; write to the assistant instead";
            return Err(Refusal::forbidden("builder_off", off));
        }
        self.is_there(own, conversation)
    }
}

impl By {
    /// The run that answers a message, as it stands now, or the notice with which the hub did.
    pub async fn stands(self) -> Answer<Result<Run, Json>> {
        Ok(match self {
            Self::Hub(notice) => Err(notice),
            Self::New(run) => Ok(run.await.map_err(Refusal::broken)??),
            Self::Before(run) => Ok(*run),
        })
    }
}

/// What came of a message that was taken before.
fn before(Taken { message, answer, run }: Taken) -> Answer<Received> {
    let by = match (run, message.read::<Message>()?) {
        (Some(run), _) => By::Before(Box::new(shown(&run)?)),
        (None, Message { run: None, .. }) => By::Hub(answer.unwrap_or_else(|| message.clone())),
        // It went with the oldest of the conversation.
        (None, Message { run: Some(id), conversation, .. }) => By::Before(Box::new(Run::forgotten(id, conversation))),
    };
    Ok(Received { message, by })
}
