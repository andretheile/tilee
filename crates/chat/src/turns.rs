//! Whose turn it is: what waits goes to the account's workspace one after the other, one run of the assistant and one of
//! the builder at a time.

use std::sync::Arc;

use tilee_boards::{Board, View};
use tilee_channels::TileChat;
use tilee_kit::{Account, Answer, Everyone, Own, Refusal, secrets};
use tilee_model::{Offer, Offers, On, Stands};
use tilee_rules::Language;
use tilee_rules::agents::{Agent, ModelKey, RunToken, label};
use tilee_rules::run_paths::RunKind;
use tilee_rules::said::Sentence;
use tilee_rules::say;
use tilee_rules::triggers::{self, AgentRun, Id, RunCancel, RunNotes};
use tilee_storage::State;
use tilee_workspaces::{Outcome, Trigger};

use crate::agents::{self, held_back};
use crate::conversation::{Conversation, Mode};
use crate::ending::End;
use crate::going::{Its, Secrets};
use crate::message::{Message, Notice, one_of};
use crate::run::{ErrorKind, Internet, Kept, Origin, Run, RunError, Status, Underway};
use crate::settings::{Kind, Setting, internet, setting};
use crate::told::{self, Around, Prompt, listener};
use crate::{Chat, Settled, SettledSince, store};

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
    /// The server's own models that the account may use.
    server_ai: Offers,
    language: Option<Language>,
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
                if may { asks.between(everyone, &of, ahead, settled) } else { Ok(None) }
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
            Some(notes) => Some(SettledSince { since: told::since(own, &kept)?, tiles: told::notes::tiles(&notes), most: told::SETTLED }),
            None => None,
        };
        Ok(Some(Ahead { person: kept.person(own.id()), run: kept.run.id, settled }))
    }

    /// Whose notes a run uses, by the board as it is now: a folder may have got or lost a tile. The builder's uses none.
    fn notes(&self, own: &Account<'_>, kept: &Kept, board: &Board) -> Answer<Option<RunNotes>> {
        let Run { conversation, routine, .. } = &kept.run;
        if *conversation == Conversation::Builder {
            return Ok(None);
        }
        let routine = routine.as_ref().map(|routine| self.standing(own, &routine.id)).transpose()?.flatten();
        told::notes::of(own, board, conversation, routine.as_ref()).map(Some)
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
        let (agent, setting, offer) = match its_agent(own, &kept, message.as_ref(), between)? {
            Ok(its) => its,
            Err(why) => {
                self.end(own, kept, Some(why), End::default())?;
                return Ok(Begun::Again);
            }
        };
        let kind = Kind::of(&kept.run);
        kept.setting = setting;
        let its_own = kept.run.routine.as_ref().map(|routine| self.standing(own, &routine.id)).transpose()?.flatten().and_then(|standing| standing.internet);
        let internet = internet(own, kind, its_own)?;
        kept.run.internet = internet.as_ref().map(|(asked, _)| Internet { asked: *asked, given: None, note: None, note_said: None });
        let (token, now) = (format!("{}{}", RunToken::PREFIX, secrets::random_secret()), own.now());
        let made = |_| Refusal::impossible("a secret that no run would take");
        let served_model = match offer {
            Some(offer) => {
                // It keeps to this one, whatever its person chooses meanwhile.
                kept.setting.model = Some(offer.model.to_string());
                offer.with(format!("{}{}", ModelKey::PREFIX, secrets::random_secret()).try_into().map_err(made)?)
            }
            None => None,
        };
        (kept.token, kept.model_key) = (Some(secrets::hash(&token)), served_model.as_ref().map(|model| secrets::hash(&model.key)));
        let has = Secrets { token: secrets::hash(&token), model_key: kept.model_key.clone().map(|key| (key, kept.setting.model.clone())) };
        (kept.run.status, kept.run.started_at) = (Status::Running, Some(now));
        let prompt = kept.prompt.take();

        let words = prompt.clone().or(message.as_ref().map(|message| message.text.clone())).unwrap_or_default();
        let notes = self.notes(own, &kept, board)?;
        let around = Around { board, has_builder: between.has_builder, settled: &between.settled, notes: notes.as_ref() };
        let Prompt { text, introduces } = self.tells(own, &kept, message.as_ref(), words, &around)?;
        if introduces {
            introduced(own, &kept.run.conversation, Some(listener(&kept)))?;
        }
        let brought = message.map(|message| message.attachments).unwrap_or_default();
        let files = self.files.waiting(own, &brought)?;
        let left_out = brought.into_iter().filter(|file| files.iter().all(|there| *there.id != *file.id)).map(|file| file.name).collect();
        let agent_run = AgentRun {
            run: Id::made(&kept.run.id),
            agent,
            prompt: text,
            conversation: Id::made(&kept.session),
            new_conversation: kept.starts_session,
            kind: match kind {
                Kind::Builder => RunKind::Builder,
                Kind::Assistant => RunKind::Assistant,
                Kind::Routine => RunKind::Routine,
            },
            model: kept.setting.model.clone().filter(|_| served_model.is_none()),
            effort: kept.setting.effort.clone(),
            run_token: token.try_into().map_err(made)?,
            internet: internet.map_or_else(Default::default, |(level, sites)| triggers::Internet { level: Some(level), sites }),
            raw: kept.raw,
            own_mcp: self.asks.apps_tools.get().cloned(),
            attachments: Some(files).filter(|files| !files.is_empty()),
            language: between.language,
            notes,
            routine: kept.run.routine.as_ref().map(|routine| triggers::Routine { id: routine.id.clone(), title: routine.title.clone(), quiet: kept.quiet }),
            served_model,
        };
        store::keep_run(own, &kept)?;
        let its = Its { account: own.id().into(), run: kept.run.id.as_str().into(), kind: kept.kind() };
        let (going, conversation) = (Arc::clone(&self.going), kept.run.conversation.clone());
        own.after(move || going.begins(its, conversation, has, now));
        self.show_run(own, &kept.run)?;
        Ok(Begun::Goes(Box::new(Goes { waited: now.0 - kept.taken_at.0, run: kept.run, prompt, introduces, left_out, agent_run: Trigger::new(agent_run) })))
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
        (kept.run.status, kept.run.started_at, kept.prompt) = (Status::Queued, None, prompt);
        (kept.token, kept.model_key) = (None, None);
        store::keep_run(own, &kept)?;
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
    Trigger::new(RunCancel { run: Id::made(run) })
}

/// The agent that does a run, how it is set, and the server's model for it where that is the server's AI.
type Does<'a> = (Agent, Setting, Option<&'a Offer>);

/// Who does the run, or why it never begins. All that may have changed while it waited is asked again.
fn its_agent<'a>(own: &Own<'_>, kept: &Kept, message: Option<&Message>, between: &'a Between) -> Answer<Result<Does<'a>, RunError>> {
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
    let setting = setting(own, agent, Kind::of(run))?;
    let offer = match (agent, setting.model.as_deref()) {
        (Agent::Server, chosen) => match (between.server_ai.named(chosen), chosen) {
            // Its run hears from the hub when a computer is off, and says so.
            (Some(offer), _) => match may_begin(offer) {
                Ok(()) => Some(offer),
                Err(why) => return Ok(Err(RunError::new(ErrorKind::Unavailable, why))),
            },
            (None, Some(_)) if !between.server_ai.is_empty() => return Ok(Err(RunError::new(ErrorKind::Unavailable, say!("chat.server_ai_model_gone")))),
            (None, _) => return Ok(Err(RunError::new(ErrorKind::Unavailable, say!("chat.no_server_ai")))),
        },
        _ => None,
    };
    Ok(match held_back(own, agent)? {
        Some(why) => Err(RunError::new(ErrorKind::Unavailable, say!("chat.not_started", reason = agents::NoAgent::sentence(why)))),
        None => Ok((agent, setting, offer)),
    })
}

/// Why no run begins with a model of the server that its person may use.
fn may_begin(offer: &Offer) -> Result<(), Sentence> {
    match (offer.stands, &offer.on) {
        (Stands::Comes, _) => Err(say!("chat.server_ai_comes")),
        (Stands::Spent, On::Provider { dollars, .. }) => Err(say!("chat.server_ai_spent", dollars = dollars.to_string(), model = offer.called())),
        (Stands::Spent | Stands::Away | Stands::There, _) => Ok(()),
    }
}

/// Keeps who was told what a chat about a tile is about, if anybody was.
pub(crate) fn introduced(own: &Own<'_>, conversation: &Conversation, listener: Option<String>) -> Answer<()> {
    if let Conversation::Tile(tile) = conversation
        && let Some(mut chat) = own.get::<TileChat>(tile)?
        && chat.introduced_session != listener
    {
        chat.introduced_session = listener;
        own.put(&chat)?;
    }
    Ok(())
}

impl Chat {
    /// Nothing for an account that is not served, whose runs do not begin.
    fn between(&self, everyone: &Everyone<'_>, account: &str, Ahead { run, person, .. }: Ahead, settled: Vec<Settled>) -> Answer<Option<Between>> {
        if everyone.state(account)? != State::Served {
            return Ok(None);
        }
        let language = everyone.choices(account)?.and_then(|choices| choices.language?.parse().ok());
        let has_builder = everyone.choices(&person)?.is_some_and(|choices| choices.builder);
        let server_ai = self.server_ai(everyone, account)?;
        Ok(Some(Between { run, has_builder, server_ai, language, settled }))
    }
}
