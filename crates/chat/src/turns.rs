//! Whose turn it is: what waits goes to the account's workspace one after the other, one run of the assistant and one of
//! the builder at a time.

use std::sync::Arc;

use serde_json::json;
use tilee_kit::{Answer, Everyone, Own, secrets};
use tilee_rules::agents::{Agent, RunToken, label};
use tilee_rules::say;
use tilee_storage::{Json, State};
use tilee_workspaces::{Outcome, Trigger};

use crate::Chat;
use crate::agents::{self, held_back};
use crate::conversation::{Conversation, Mode};
use crate::ending::End;
use crate::going::Its;
use crate::message::Message;
use crate::run::{ErrorKind, Internet, Kept, Origin, Run, RunError, Status, Underway};
use crate::settings::{Kind, internet, setting};

/// What a run needs of what is between the accounts.
struct Between {
    /// Whom the run is for.
    person: String,
    has_builder: bool,
    language: Option<String>,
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
        if !self.workspaces.is_there(account) {
            return Ok(false);
        }
        let person = self.kit.look(account, move |own| Ok(Underway::of(own)?.next(mode).map(|(kept, _)| kept.person(own.id()))));
        let Some(person) = person.await? else { return Ok(false) };
        let (of, chat) = (Arc::clone(account), self.clone());
        let begins = self.kit.change_if(
            account,
            move |everyone| Between::of(everyone, &of, person),
            move |own, between| match between {
                Some(between) => chat.begin(own, mode, &between),
                None => Ok(Begun::None),
            },
        );
        match begins.await? {
            Begun::None => Ok(false),
            Begun::Again => Ok(true),
            Begun::Goes(goes) => self.send(account, *goes).await.map(|()| false),
        }
    }

    /// Takes the run whose turn it is. It is stored as one that goes before it does, so that it is never sent twice.
    fn begin(&self, own: &Own<'_>, mode: Mode, between: &Between) -> Answer<Begun> {
        let Some((mut kept, message)) = Underway::of(own)?.next(mode) else { return Ok(Begun::None) };
        if kept.person(own.id()) != between.person {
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
        let internet = internet(own, kind)?;
        kept.run.internet = internet.as_ref().map(|(asked, _)| Internet { asked: *asked, given: None, note: None, note_said: None });
        let (token, now) = (format!("{}{}", RunToken::PREFIX, secrets::random_secret()), own.now());
        let hash = secrets::hash(&token);
        kept.token = Some(hash.clone());
        (kept.run.status, kept.run.started_at) = (Status::Running, Some(now));
        let prompt = kept.prompt.take();

        let text = prompt.clone().or(message.map(|message| message.text)).unwrap_or_default();
        let mut agent_run = Trigger::new("agent-run")
            .with("run", &kept.run.id)
            .with("agent", agent)
            .with("prompt", between.tells(&kept, text))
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
        if let Some(language) = &between.language {
            agent_run = agent_run.with("language", language);
        }
        if let Some(routine) = &kept.run.routine {
            agent_run = agent_run.with("routine", json!({ "id": routine.id, "title": routine.title, "quiet": kept.quiet }));
        }

        own.keep_run(Some(&Json::of(&kept)?), &[])?;
        let its = Its { account: own.id().into(), run: kept.run.id.as_str().into(), kind: kept.kind() };
        let going = Arc::clone(&self.going);
        own.after(move || going.begins(its, hash, now));
        self.show_run(own, &kept.run)?;
        Ok(Begun::Goes(Box::new(Goes { waited: now.0 - kept.taken_at.0, run: kept.run, prompt, agent_run })))
    }

    async fn send(&self, account: &Arc<str>, Goes { run, prompt, agent_run, waited }: Goes) -> Answer<()> {
        let id = run.id.clone();
        let Ok(asked) = self.workspaces.ask(account, agent_run).await else {
            // The workspace went away just now.
            let chat = self.clone();
            return self.kit.change(account, move |own| chat.waits_again(own, &id, prompt)).await;
        };
        if !self.going.is_sent(&id) {
            // Whoever stopped it meanwhile could not ask the workspace for that yet.
            self.workspaces.tell(account, &stop(&id));
        }
        let (mode, origin) = match run.conversation {
            Conversation::Builder => ("builder", run.origin),
            _ => ("assistant", run.origin),
        };
        let origin = if origin == Origin::Routine { "routine" } else { "chat" };
        self.kit.log.info("chat.dispatched", &[("run", &id), ("agent", &run.agent), ("mode", &mode), ("origin", &origin), ("ms", &waited)]);
        let (chat, account) = (self.clone(), Arc::clone(account));
        self.kit.work.stay(async move {
            let outcome = asked.outcome().await;
            let _going = chat.kit.work.going();
            chat.answered(&account, &id, outcome).await;
        });
        Ok(())
    }

    /// It did not reach the workspace.
    fn waits_again(&self, own: &Own<'_>, run: &str, prompt: Option<String>) -> Answer<()> {
        let Some((mut kept, _)) = Underway::of(own)?.take_going(run) else { return Ok(()) };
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

/// Told to the assistant of a person whose builder is switched off.
const NO_BUILDER: &str = "This person works without a builder: nobody makes or changes tiles for them. Never offer to hand something to a builder or use `bin/board suggest-build`; say what can be done with their data, Today, routines or tiles from the gallery.";

impl Between {
    /// Nothing for an account that is not served, whose runs do not begin.
    fn of(everyone: &Everyone<'_>, account: &str, person: String) -> Answer<Option<Self>> {
        if everyone.state(account)? != State::Served {
            return Ok(None);
        }
        let language = everyone.choices(account)?.and_then(|choices| choices.language);
        let has_builder = everyone.choices(&person)?.is_some_and(|choices| choices.builder);
        Ok(Some(Self { person, has_builder, language }))
    }

    /// What the agent is told in the end: the person's words or the routine's, and before them what it has to know. A
    /// command for the agent itself goes as it is.
    fn tells(&self, kept: &Kept, text: String) -> String {
        if kept.raw || self.has_builder { text } else { format!("{NO_BUILDER}\n\n{text}") }
    }
}
