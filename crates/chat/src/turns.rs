//! Whose turn it is: what waits goes to the account's workspace one after the other, one run of the assistant and one of
//! the builder at a time.

use std::sync::Arc;

use serde_json::json;
use tilee_boards::{Board, View};
use tilee_channels::TileChat;
use tilee_kit::{Account, Answer, Everyone, Own, secrets};
use tilee_rules::agents::{Agent, RunToken, label};
use tilee_rules::say;
use tilee_storage::{Json, State};
use tilee_workspaces::{Outcome, Trigger};

use crate::agents::{self, held_back};
use crate::conversation::{Conversation, Mode};
use crate::ending::End;
use crate::going::Its;
use crate::message::{Message, Notice, one_of};
use crate::run::{ErrorKind, Internet, Kept, Origin, Run, RunError, Status, Underway};
use crate::settings::{Kind, internet, setting};
use crate::told::notes::Notes;
use crate::told::{self, Around, Prompt};
use crate::{Chat, Settled, SettledSince};

/// The run whose turn it is, and what has to be asked elsewhere before it goes.
struct Ahead {
    run: String,
    /// Whom it is for.
    person: String,
    /// The questions to other people that it is told of.
    settled: Option<SettledSince>,
}

/// What a run needs of what is between the accounts.
struct Between {
    run: String,
    has_builder: bool,
    language: Option<String>,
    settled: Vec<Settled>,
}

/// What became of the run whose turn it was.
enum Begun {
    /// None may go now.
    None,
    /// It was over before it went, or somebody else was asked for. The next one is looked for anew.
    Again,
    Goes(Box<Goes>),
}

/// A run that is stored as one that goes, and is about to be sent to its workspace.
struct Goes {
    run: Run,
    /// What goes back when it cannot be sent.
    prompt: Option<String>,
    /// It says to its agent session which tile the chat is about.
    introduces: bool,
    /// The names of files that its message brought and that waited too long to go with it.
    left_out: Vec<String>,
    agent_run: Trigger,
    /// How long it waited, in milliseconds.
    waited: i64,
}

impl Chat {
    /// Sends what waits to the account's workspace, if that is there and as far as its turn has come. It returns once that
    /// is done.
    pub(crate) async fn go_on(&self, account: &Arc<str>) {
        for mode in [Mode::Builder, Mode::Assistant] {
            loop {
                match self.next(account, mode).await {
                    Ok(true) => {}
                    Ok(false) => break,
                    Err(refusal) => {
                        self.kit.log.warn("run-not-started", &[("error", &refusal)]);
                        break;
                    }
                }
            }
        }
    }

    /// Whether there may be another one whose turn it is now.
    async fn next(&self, account: &Arc<str>, mode: Mode) -> Answer<bool> {
        let chat = self.clone();
        let next = move |own: &Account<'_>| Ok(chat.turn(own, mode)?.map(|(kept, _)| kept.wakes_for()));
        let Some(why) = self.kit.look(account, next).await? else { return Ok(false) };
        // One that falls asleep stays awake: its runner took nothing any more. One that sleeps is woken, and has it when it
        // came.
        if !self.workspaces.is_awake_for(account, why).await {
            return Ok(false);
        }
        let board = self.boards.board(account, View::Draft).await?;
        let (chat, of) = (self.clone(), Arc::clone(&board));
        let Some(ahead) = self.kit.look(account, move |own| chat.ahead(own, mode, &of)).await? else { return Ok(false) };
        let settled = match (&ahead.settled, self.asks.settled.get()) {
            (Some(which), Some(asks)) => asks(Arc::clone(account), which.clone()).await?,
            _ => Vec::new(),
        };
        let (of, asks, chat) = (Arc::clone(account), self.clone(), self.clone());
        let begins = self.kit.change_if(
            account,
            move |everyone| {
                let may = mode == Mode::Builder || asks.follows_what_it_may(everyone, &of)?;
                if may { Between::of(everyone, &of, ahead, settled) } else { Ok(None) }
            },
            move |own, between| match between {
                Some(between) => chat.begin(own, mode, &board, &between),
                None => Ok(Begun::None),
            },
        );
        match begins.await? {
            Begun::None => Ok(false),
            Begun::Again => Ok(true),
            Begun::Goes(goes) => self.send(account, *goes).await.map(|()| false),
        }
    }

    /// Whose turn it is. Nobody's while an agent is checked, whose runs that would end.
    fn turn(&self, own: &Account<'_>, mode: Mode) -> Answer<Option<(Kept, Option<Message>)>> {
        if self.checks.is_going(own.id()) { Ok(None) } else { Ok(Underway::of(own)?.next(mode)) }
    }

    fn ahead(&self, own: &Account<'_>, mode: Mode, board: &Board) -> Answer<Option<Ahead>> {
        let Some((kept, _)) = self.turn(own, mode)? else { return Ok(None) };
        let settled = match self.notes(own, &kept, board)?.filter(|_| !kept.raw) {
            Some(notes) => Some(SettledSince { since: told::since(own, &kept)?, tiles: notes.tiles(), most: told::SETTLED }),
            None => None,
        };
        Ok(Some(Ahead { person: kept.person(own.id()), run: kept.run.id, settled }))
    }

    /// Whose notes a run uses, by the board as it is now: a folder may have got or lost a tile. The builder's uses none.
    fn notes(&self, own: &Account<'_>, kept: &Kept, board: &Board) -> Answer<Option<Notes>> {
        let Run { conversation, routine, .. } = &kept.run;
        if *conversation == Conversation::Builder {
            return Ok(None);
        }
        let routine = routine.as_ref().map(|routine| self.standing(own, &routine.id)).transpose()?.flatten();
        Notes::of(own, board, conversation, routine.as_ref()).map(Some)
    }

    /// Takes the run whose turn it is. It is stored as one that goes before it does, so that it is never sent twice.
    fn begin(&self, own: &Own<'_>, mode: Mode, board: &Board, between: &Between) -> Answer<Begun> {
        let Some((mut kept, message)) = self.turn(own, mode)? else { return Ok(Begun::None) };
        if kept.run.id != between.run {
            return Ok(Begun::Again);
        }
        if self.is_there(own, &kept.run.conversation).is_err() {
            // The chat about a tile was removed while a message to it was on its way.
            self.clear(own, &kept.run.conversation)?;
            return Ok(Begun::Again);
        }
        let agent = match its_agent(own, &kept, message.as_ref(), between)? {
            Ok(agent) => agent,
            Err(why) => {
                self.end(own, kept, Some(why), End::default())?;
                return Ok(Begun::Again);
            }
        };
        let kind = Kind::of(&kept.run);
        kept.setting = setting(own, agent, kind)?;
        let its_own = kept.run.routine.as_ref().map(|routine| self.standing(own, &routine.id)).transpose()?.flatten().and_then(|standing| standing.internet);
        let internet = internet(own, kind, its_own)?;
        kept.run.internet = internet.as_ref().map(|(asked, _)| Internet { asked: *asked, given: None, note: None, note_said: None });
        let (token, now) = (format!("{}{}", RunToken::PREFIX, secrets::random_secret()), own.now());
        let hash = secrets::hash(&token);
        kept.token = Some(hash.clone());
        (kept.run.status, kept.run.started_at) = (Status::Running, Some(now));
        let prompt = kept.prompt.take();

        let words = prompt.clone().or(message.as_ref().map(|message| message.text.clone())).unwrap_or_default();
        let notes = self.notes(own, &kept, board)?;
        let around = Around { board, has_builder: between.has_builder, settled: &between.settled, notes: notes.as_ref() };
        let Prompt { text, introduces } = self.tells(own, &kept, message.as_ref(), words, &around)?;
        if introduces {
            introduced(own, &kept.run.conversation, Some(&kept.session))?;
        }
        let mut agent_run = Trigger::new("agent-run")
            .with("run", &kept.run.id)
            .with("agent", agent)
            .with("prompt", text)
            .with("conversation", &kept.session)
            .with("newConversation", kept.starts_session)
            .with("mode", if mode == Mode::Builder { "builder" } else { "assistant" })
            .with("origin", kept.run.origin)
            .with("model", &kept.setting.model)
            .with("effort", &kept.setting.effort)
            .with("runToken", token);
        if let Some((level, sites)) = internet {
            agent_run = agent_run.with("internet", level);
            if let Some(sites) = sites {
                agent_run = agent_run.with("sites", sites);
            }
        }
        if kept.raw {
            agent_run = agent_run.with("raw", true);
        }
        if let Some(tools) = self.asks.apps_tools.get() {
            agent_run = agent_run.with("ownMcp", tools);
        }
        let brought = message.map(|message| message.attachments).unwrap_or_default();
        let files = self.files.waiting(own, &brought)?;
        let left_out = brought.into_iter().filter(|file| files.iter().all(|there| there.id != file.id)).map(|file| file.name).collect();
        if !files.is_empty() {
            agent_run = agent_run.with("attachments", files);
        }
        if let Some(language) = &between.language {
            agent_run = agent_run.with("language", language);
        }
        if let Some(notes) = notes {
            agent_run = agent_run.with("notes", notes);
        }
        if let Some(routine) = &kept.run.routine {
            agent_run = agent_run.with("routine", json!({ "id": routine.id, "title": routine.title, "quiet": kept.quiet }));
        }

        own.keep_run(Some(&Json::of(&kept)?), &[])?;
        let its = Its { account: own.id().into(), run: kept.run.id.as_str().into(), kind: kept.kind() };
        let going = Arc::clone(&self.going);
        own.after(move || going.begins(its, hash, now));
        self.show_run(own, &kept.run)?;
        Ok(Begun::Goes(Box::new(Goes { waited: now.0 - kept.taken_at.0, run: kept.run, prompt, introduces, left_out, agent_run })))
    }

    async fn send(&self, account: &Arc<str>, Goes { run, prompt, introduces, left_out, agent_run, waited }: Goes) -> Answer<()> {
        let id = run.id.clone();
        let Ok(asked) = self.workspaces.ask(account, agent_run).await else {
            // The workspace went away just now.
            let chat = self.clone();
            return self.kit.change(account, move |own| chat.waits_again(own, &id, prompt, introduces)).await;
        };
        if !self.going.is_sent(&id) {
            // Whoever stopped it meanwhile could not ask the workspace for that yet.
            self.workspaces.tell(account, stop(&id));
        }
        let (mode, origin) = match run.conversation {
            Conversation::Builder => ("builder", run.origin),
            _ => ("assistant", run.origin),
        };
        let origin = if origin == Origin::Routine { "routine" } else { "chat" };
        self.kit.log.info("chat.dispatched", &[("run", &id), ("agent", &run.agent), ("mode", &mode), ("origin", &origin), ("ms", &waited)]);
        let (chat, whose) = (self.clone(), Arc::clone(account));
        asked.then(async move |outcome| chat.answered(&whose, &id, outcome).await);
        if left_out.is_empty() {
            return Ok(());
        }
        let which = if left_out.len() == 1 { "one" } else { "many" };
        let says = one_of("chat.attachment_dropped", which, [("files", left_out.join(", ").into())]);
        let chat = self.clone();
        self.kit.change(account, move |own| chat.notice_of(own, &run, Notice::Attachment, says)).await
    }

    /// It did not reach the workspace.
    fn waits_again(&self, own: &Own<'_>, run: &str, prompt: Option<String>, introduces: bool) -> Answer<()> {
        let Some((mut kept, _)) = Underway::of(own)?.take_going(run) else { return Ok(()) };
        if introduces {
            introduced(own, &kept.run.conversation, None)?;
        }
        (kept.run.status, kept.run.started_at, kept.token, kept.prompt) = (Status::Queued, None, None, prompt);
        own.keep_run(Some(&Json::of(&kept)?), &[])?;
        let (going, id) = (Arc::clone(&self.going), kept.run.id.clone());
        own.after(move || going.over(&id));
        self.show_run(own, &kept.run)
    }

    /// What a workspace says at once of a run that it got: whether it took it.
    async fn answered(&self, account: &str, run: &str, Outcome { ok, message, timed_out, .. }: Outcome) {
        if ok {
            return;
        }
        let refused = move |chat: &Self, own: &Own<'_>, kept: Kept| {
            let why = match (timed_out, message.text.is_empty()) {
                // What it does says that it was taken.
                (true, _) if chat.going.was_heard(&kept.run.id) => return Ok(()),
                (true, _) => say!("chat.no_answer"),
                (false, true) => say!("chat.not_started_by_workspace"),
                (false, false) => message,
            };
            chat.end(own, kept, Some(RunError::new(ErrorKind::Crash, why)), End::default()).map(drop)
        };
        self.with_going(account, run, refused).await;
    }

    /// Does something with a run if it still goes, with nobody waiting for it.
    pub(crate) async fn with_going(&self, account: &str, run: &str, what: impl FnOnce(&Self, &Own<'_>, Kept) -> Answer<()> + Send + 'static) {
        let (chat, id) = (self.clone(), run.to_owned());
        let change = self.kit.change(account, move |own| match Underway::of(own)?.take_going(&id) {
            Some((kept, _)) => what(&chat, own, kept),
            None => Ok(()),
        });
        if let Err(refusal) = change.await {
            self.kit.log.warn("run-not-kept", &[("error", &refusal)]);
        }
    }
}

/// Has the workspace end a run.
pub(crate) fn stop(run: &str) -> Trigger {
    Trigger::new("run-cancel").with("run", run)
}

/// The agent that does the run, or why it never begins. All that may have changed while it waited is asked again.
fn its_agent(own: &Own<'_>, kept: &Kept, message: Option<&Message>, between: &Between) -> Answer<Result<Agent, RunError>> {
    let run = &kept.run;
    let Ok(agent) = run.agent.parse::<Agent>() else {
        // It never goes to another one than the person chose.
        let gone = label(&run.agent).unwrap_or(&run.agent);
        return Ok(Err(RunError::new(ErrorKind::Unavailable, say!("chat.agent_not_offered", agent = gone))));
    };
    if run.routine.is_none() && message.is_none() {
        return Ok(Err(RunError::new(ErrorKind::Crash, say!("chat.message_gone"))));
    }
    if run.conversation == Conversation::Builder && !between.has_builder {
        return Ok(Err(RunError::new(ErrorKind::Cancelled, say!("chat.cancelled_before"))));
    }
    Ok(match held_back(own, agent)? {
        Some(why) => Err(RunError::new(ErrorKind::Unavailable, say!("chat.not_started", reason = agents::NoAgent::sentence(why)))),
        None => Ok(agent),
    })
}

/// Keeps which agent session was told what a chat about a tile is about.
fn introduced(own: &Own<'_>, conversation: &Conversation, session: Option<&str>) -> Answer<()> {
    if let Conversation::Tile(tile) = conversation
        && let Some(mut chat) = own.get::<TileChat>(tile)?
    {
        chat.introduced_session = session.map(str::to_owned);
        own.put(&chat)?;
    }
    Ok(())
}

impl Between {
    /// Nothing for an account that is not served, whose runs do not begin.
    fn of(everyone: &Everyone<'_>, account: &str, Ahead { run, person, .. }: Ahead, settled: Vec<Settled>) -> Answer<Option<Self>> {
        if everyone.state(account)? != State::Served {
            return Ok(None);
        }
        let language = everyone.choices(account)?.and_then(|choices| choices.language);
        let has_builder = everyone.choices(&person)?.is_some_and(|choices| choices.builder);
        Ok(Some(Self { run, has_builder, language, settled }))
    }
}
