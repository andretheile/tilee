//! What people and routines have their agents do, and what comes of it: conversations, what was said in them, and runs.
//!
//! An account has one run of the assistant and one of the builder at a time; what is asked for meanwhile waits for its
//! turn. All of it is among what the account keeps, so what is done here is a part of a look at the account or of a change
//! of it. What is `async` begins one of its own.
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
mod archived;
mod asked;
mod coming;
mod commands;
mod conversation;
mod elsewhere;
mod ending;
mod files;
mod given;
mod going;
mod happened;
mod heard;
mod message;
mod needs;
mod notices;
mod playbooks;
mod routes;
mod run;
mod settings;
mod shown;
mod store;
mod tile_chats;
mod tiles;
mod told;
mod turns;

use std::any::Any;
use std::iter;
use std::pin::Pin;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use serde_json::{Value, json};
use tilee_boards::{Board, Boards, Stored};
use tilee_channels::{Channel, Channels};
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Account, Answer, By, Caller, Deleting, Everyone, Kit, Own, Refusal, Routes, RunKind, Time, Turns};
use tilee_model::{Models, OfferChanged, RunWaits};
use tilee_rules::agents::Agent;
use tilee_rules::internet::Level;
use tilee_rules::names::TileName;
use tilee_rules::said::Sentence;
use tilee_rules::say;
use tilee_storage::{Json, Outcome};
use tilee_workbench::Workbench;
use tilee_workspaces::{Arrived, Workspaces};
use tokio::sync::OnceCell;
use tokio::sync::oneshot::{self, Receiver};
use tokio::time::sleep;

use agents::{Checks, SignIns};
use ending::End;
use files::Files;
use going::{Going, Its, Secrets};
use message::Message;
use playbooks::{OnBoard, Switches};
use run::{Kept, Underway};

pub use agents::{NoAgent, commands};
pub use archived::archive;
pub use asked::{Report, Writer};
pub use coming::{Coming, Through, Took};
pub use conversation::{Conversation, Mode, NoConversation};
pub use given::{FileShown, HasFiles};
pub use message::{Notice, OfferCard};
pub use playbooks::{Came, FromIdea, Idea, Playbook};
pub use run::{ErrorKind, Internet, Origin, RoutineRef, Run, RunError, Status};
pub use told::Settled;

/// The chat of every account. Clones are the same one.
#[derive(Clone)]
pub struct Chat {
    kit: Arc<Kit>,
    workspaces: Workspaces,
    boards: Boards,
    channels: Channels,
    workbench: Arc<Workbench>,
    /// The models that the server itself has, which may come and go. Nothing in a test that has no use for them.
    models: Option<Models>,
    files: Arc<Files>,
    asks: Arc<Asks>,
    going: Arc<Going>,
    /// What a workspace says of a run is taken in the order in which it comes.
    says: Arc<Turns>,
    /// Whether the runs that went when the hub stopped are among those that go.
    taken_up: Arc<OnceCell<()>>,
    signing: Arc<SignIns>,
    checks: Arc<Checks>,
    switches: Arc<Switches>,
}

/// What the chat asks the areas that build on it.
#[derive(Default)]
struct Asks {
    routines: OnceLock<Box<AsksRoutines>>,
    settled: OnceLock<Box<AsksSettled>>,
    ideas: OnceLock<Box<AsksIdeas>>,
    offered: OnceLock<Box<AsksOffered>>,
    /// Where the tools for apps from outside are.
    apps_tools: OnceLock<String>,
    files: OnceLock<Arc<dyn HasFiles>>,
}

type AsksRoutines = dyn Fn(&Account<'_>, &str) -> Answer<Option<Standing>> + Send + Sync;
type AsksOffered = dyn Fn(&Everyone<'_>, &str, &str) -> Answer<bool> + Send + Sync;
type AsksIdeas = dyn Fn(&Everyone<'_>, &str) -> Answer<Idea> + Send + Sync;
type AsksSettled = dyn Fn(Arc<str>, SettledSince) -> Pin<Box<dyn Future<Output = Answer<Vec<Settled>>> + Send>> + Send + Sync;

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
    /// Where its person lets it tell them what it says, besides the chat.
    pub tells: Vec<Channel>,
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
    /// The channels on which its person hears of it, as they wrote there, or let the routine tell them there. What it left
    /// goes there before anything that is said once this is heard.
    pub told_on: Vec<Channel>,
}

/// News: an agent of the account is signed in, or the server's own AI is there for it.
#[derive(Clone, Debug, PartialEq)]
pub struct SignedIn {
    pub account: Arc<str>,
    pub agent: Agent,
    /// Its person just did that on the page. Otherwise the workspace says for the first time that it is.
    pub on_page: bool,
}

/// News: somebody wrote to the account's agents, or gave a command.
#[derive(Clone, Debug, PartialEq)]
pub struct Wrote {
    pub account: Arc<str>,
}

/// A run of which nothing was heard for this long is given up.
const SILENT: Duration = Duration::from_secs(5 * 60);
/// How long the end of a run may still take that the workspace could not stop: mostly it had just ended.
const ENDING: Duration = Duration::from_secs(5);

impl Chat {
    #[must_use]
    pub fn new(kit: &Arc<Kit>, workspaces: &Workspaces, boards: &Boards, channels: &Channels, workbench: &Arc<Workbench>, models: Option<Models>) -> Self {
        let chat = Self {
            kit: Arc::clone(kit),
            workspaces: workspaces.clone(),
            boards: boards.clone(),
            channels: channels.clone(),
            workbench: Arc::clone(workbench),
            models,
            files: Files::new(kit, workbench),
            asks: Arc::default(),
            going: Arc::default(),
            says: Arc::default(),
            taken_up: Arc::default(),
            signing: SignIns::new(kit, workspaces),
            checks: Arc::default(),
            switches: Arc::default(),
        };
        let goes_on = chat.clone();
        kit.on(move |Arrived { account, .. }: &Arrived| {
            let (chat, account) = (goes_on.clone(), Arc::clone(account));
            goes_on.kit.work.begin(async move {
                chat.tells_what_is_off(&account).await;
                chat.go_on(&account).await;
            });
        });
        let settles = chat.clone();
        kit.on(move |stored: &Stored| settles.hears_of_draft(stored));
        boards.adds(OnBoard(chat.clone()));
        let has = chat.clone();
        channels.lists(move |asker| {
            let chat = has.clone();
            async move { chat.notices(&asker).await }
        });
        let (going, checks, switches) = (Arc::clone(&chat.going), Arc::clone(&chat.checks), Arc::clone(&chat.switches));
        kit.on(move |Deleting { account }: &Deleting| {
            going.forget(account);
            checks.forget(account);
            switches.forget(account);
        });
        let offers = chat.clone();
        kit.on(move |OfferChanged { accounts }: &OfferChanged| offers.hears_of_offers(accounts.clone()));
        let waits = chat.clone();
        kit.on(move |RunWaits { account, run, before }: &RunWaits| {
            if let Some(conversation) = waits.going.waits(run, *before) {
                let event = json!({ "conversation": conversation, "run": run, "event": { "type": "waits", "before": before } });
                waits.kit.live.tell(&Topic::Account(Arc::clone(account)), &Event::new("chat", &event));
            }
        });
        chat.says_what_happens();
        chat.hears_of_tiles();
        let needs = chat.clone();
        workspaces.keeps_awake(move |only, _| {
            let chat = needs.clone();
            async move { chat.needs(only).await }
        });
        let looks = chat.clone();
        kit.work.every("runs", Duration::from_secs(15), move || {
            let chat = looks.clone();
            async move { chat.give_up_the_silent().await }
        });
        let looks = chat.clone();
        kit.work.every("playbooks", playbooks::LOOKS, move || {
            let chat = looks.clone();
            async move { chat.switches_off_what_is_gone().await }
        });
        chat.listens();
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
    pub fn asks_settled<F: Future<Output = Answer<Vec<Settled>>> + Send + 'static>(&self, how: impl Fn(Arc<str>, SettledSince) -> F + Send + Sync + 'static) {
        _ = self.asks.settled.set(Box::new(move |account, which| Box::pin(how(account, which))));
    }

    /// Says once where apps from outside find this server's tools. A person may have added those to the very account that an
    /// agent is signed in with. It would use the board through them with the rights of an app instead of those of its run, so
    /// each run says where they are and its agent is kept from them.
    pub fn keeps_from(&self, apps_tools: String) {
        _ = self.asks.apps_tools.set(apps_tools);
    }

    /// Says once whether a tile of an account is in the gallery, so that a person hears it when their builder changed it.
    pub fn asks_offered(&self, how: impl Fn(&Everyone<'_>, &str, &str) -> Answer<bool> + Send + Sync + 'static) {
        _ = self.asks.offered.set(Box::new(how));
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
        store::keep_run(own, &kept)?;
        drop(self.will_go(own, kept.run.id.clone()));
        Ok(Ok(kept.run))
    }

    /// The runs of the account that wait or go, the first asked for first.
    pub fn underway(&self, own: &Account<'_>) -> Answer<Vec<Run>> {
        Ok(Underway::of(own)?.into_iter().collect())
    }

    /// What the account's agents do right now. A check has one build and one assist.
    pub fn at_work(&self, own: &Account<'_>) -> Answer<Vec<RunKind>> {
        if self.checks.is_going(own.id()) {
            return Ok(vec![RunKind::Builder, RunKind::Assistant]);
        }
        Ok(Underway::of(own)?.going().map(|kept| kept.kind()).collect())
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

    /// Lets a person's agent build for them or no longer: in their own account, and in the page accounts that they manage.
    /// What it still builds for them ends then. The answer is the directory's: whether this changed anything.
    pub fn lets_build(&self, everyone: &Everyone<'_>, person: &str, on: bool) -> Answer<Outcome<bool>> {
        let set = everyone.set_builder(person, on)?;
        let Ok(is_new) = set else { return Ok(set) };
        let pages = everyone.managed_by(person)?.into_iter().map(|page| page.id);
        let accounts: Vec<String> = iter::once(person.to_owned()).chain(pages).collect();
        let (chat, person) = (self.clone(), person.to_owned());
        everyone.after(move || {
            for account in accounts {
                if is_new {
                    chat.kit.live.tell(&Topic::Account(account.as_str().into()), &Event::changed("builder"));
                }
                if !on {
                    let (of, person) = (chat.clone(), person.clone());
                    chat.kit.work.begin(async move { of.stops_building(&account, person).await });
                }
            }
        });
        Ok(set)
    }

    /// A run as it stands once it went, or was found to wait. For whoever asks after the change in which it was started.
    pub async fn stands(&self, account: &Arc<str>, run: String) -> Answer<Run> {
        self.go_on(account).await;
        self.kit.look(account, move |own| store::run(own, &run)?.map_or_else(|| Err(routes::gone(own, &run)?), |kept| run::shown(&kept))).await
    }

    /// Somebody came to `<the tiles' origin>/probe/<secret>`. Whether that is where a check of an agent was led that goes now.
    #[must_use]
    pub fn was_led_here(&self, secret: &str) -> bool {
        self.checks.is_led_here(secret)
    }

    /// Puts ideas of the gallery under the answer of a builder's run, which it offers instead of building: `caller` is that
    /// run, and what it offered before goes.
    pub async fn offers(&self, caller: &Caller, run: &str, ideas: Vec<OfferCard>) -> Answer<()> {
        match &caller.by {
            By::Run(by) if by.kind == RunKind::Builder && *by.id == *run => {}
            By::Run(by) if by.kind == RunKind::Builder => return Err(Refusal::missing("unknown_run", "there is no such run")),
            _ => return Err(Refusal::forbidden("token_not_allowed", "offer cards come from a builder run, with its run token")),
        }
        let run = run.to_owned();
        let offers = self.kit.change_as(caller, move |own| {
            let Some((mut kept, _)) = Underway::of(own)?.take_going(&run) else { return Err(routes::gone(own, &run)?) };
            kept.under.offers = ideas;
            store::keep_run(own, &kept)
        });
        offers.await
    }

    /// Says something about a run in its conversation in the hub's own name.
    pub fn notice_of(&self, own: &Own<'_>, run: &Run, about: Notice, sentence: Sentence) -> Answer<()> {
        self.say(own, None, &[Message::about(run, about, sentence, own.now())])
    }

    /// Says something in a conversation in the hub's own name.
    pub fn notice(&self, own: &Own<'_>, conversation: Conversation, about: Notice, sentence: Sentence) -> Answer<()> {
        self.say(own, None, &[Message::notice(conversation, about, sentence, own.now())])
    }

    /// Greets somebody who comes for the first time: `agent` is signed in and builds for them now, and here are a few things
    /// that they could ask it for.
    pub fn welcomes(&self, own: &Own<'_>, agent: Agent) -> Answer<()> {
        let mut greeting = Message::notice(Conversation::Builder, Notice::Welcome, say!("welcome.greeting", agent = agent.label()), own.now());
        greeting.suggests([say!("welcome.freezer"), say!("welcome.cake"), say!("welcome.colours")]);
        self.say(own, None, &[greeting])
    }

    /// Ends what the builder does for a person in an account, and what it was still to do.
    async fn stops_building(&self, account: &str, person: String) {
        let chat = self.clone();
        let stops = self.kit.change(account, move |own| {
            let theirs = Underway::of(own)?.all_in(&Conversation::Builder).filter(|kept| kept.person(own.id()) == person);
            for kept in theirs.collect::<Vec<_>>() {
                chat.stop(own, &kept.run.id)?;
            }
            Ok(())
        });
        if let Err(refusal) = stops.await {
            self.kit.log.warn("run-not-kept", &[("error", &refusal)]);
        }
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
            for (account, runs) in self.kit.where_runs_go(store::underway).await? {
                let (going, account, all) = (Arc::clone(&self.going), Arc::<str>::from(account), runs.len());
                let unread = all - Underway::read(runs).all().count();
                if unread > 0 {
                    self.kit.log.warn("runs-unread", &[("account", &format_args!("@{account}")), ("count", &unread)]);
                }
                let look = self.kit.look(&Arc::clone(&account), move |own| {
                    for kept in Underway::of(own)?.going() {
                        let its = Its { account: Arc::clone(&account), run: kept.run.id.as_str().into(), kind: kept.kind() };
                        going.went_on(
                            its,
                            kept.run.conversation,
                            Secrets { token: kept.token.unwrap_or_default(), model_key: kept.model_key.map(|key| (key, kept.setting.model)) },
                            own.now(),
                        );
                    }
                    Ok(())
                });
                look.await?;
            }
            Ok(())
        };
        self.taken_up.get_or_try_init(takes).await.copied()
    }

    /// Has a new run go at once if its turn has come, and otherwise tells the pages that it waits. That does not depend on
    /// whoever asked for it, who may be gone: they can hear how it stands then.
    fn will_go(&self, own: &Own<'_>, run: String) -> Receiver<Answer<Run>> {
        let (tells, told) = oneshot::channel();
        let (chat, account): (_, Arc<str>) = (self.clone(), own.id().into());
        own.after(move || {
            let kit = Arc::clone(&chat.kit);
            kit.work.begin(async move {
                if let Err(Err(refusal)) = tells.send(chat.comes(&account, run).await) {
                    chat.kit.log.warn("run-not-shown", &[("error", &refusal)]);
                }
            });
        });
        told
    }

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

    /// The next run of the conversation knows nothing of what was said before, which stays. The answer is the message
    /// that says so.
    fn start_anew(&self, own: &Own<'_>, conversation: Conversation) -> Answer<Json> {
        let divider = Message::notice(conversation, Notice::Conversation, say!("chat.new_conversation"), own.now());
        let stands = store::start_anew(own, &divider)?;
        // Asked for twice, there is one.
        if stands.read::<Message>()?.id == divider.id {
            self.show_message(own, &divider);
        }
        Ok(stands)
    }

    /// Writes what became of a run, and what is said with that.
    fn say(&self, own: &Own<'_>, kept: Option<&Kept>, messages: &[Message]) -> Answer<()> {
        if let Some(kept) = kept {
            store::keep_run(own, kept)?;
        }
        for message in messages {
            store::say(own, message)?;
            self.show_message(own, message);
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

    /// Tells the other areas, once it is kept.
    fn is_news(&self, own: &Own<'_>, news: impl Any + Clone + Send + Sync) {
        let kit = Arc::clone(&self.kit);
        own.after(move || kit.tell(&news));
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
