//! What an agent asks its person to do in the settings: to change some of them with one press, to type a key, or to open
//! a page there. It stands under its answer, and the page of the board draws all of it.
//!
//! An agent changes no setting. What it proposes is kept here until its person says yes or no, and it is their page that
//! changes the settings then, as if they had done it in the settings themselves. So a proposal can never do more than they
//! could. What decides who sees or does something, such as sharing, the internet of an agent, signing in or apps with
//! access, cannot be proposed at all: an agent hands over the page where that is decided.
//!
//! Of a key an agent says the name, and no more. The value goes from the field that the page draws to where the scripts
//! run, sealed for that alone (`secrets` of the workbench). Nothing of it comes by here.

use std::borrow::Cow;
use std::collections::BTreeMap;
use std::str::FromStr;
use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Json;
use axum::routing;
use schemars::{JsonSchema, Schema, SchemaGenerator, json_schema};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tilee_boards::{Board, View};
use tilee_channels::{self as channels, Asker, Lacks, Toggle};
use tilee_kit::live::Event;
use tilee_kit::typed::{Body, get, post};
use tilee_kit::{Account, Answer, By, Caller, Everyone, Own, Record, Refusal, Routes, RunKind, Sent, Time, Who};
use tilee_rules::Language;
use tilee_rules::agents::Agent;
use tilee_rules::clock::Zone;
use tilee_rules::secrets::SecretName;
use tilee_rules::settings_pages::{PAGES, SettingsPage};
use tilee_rules::text::first_units;

use super::{Kind, Listed, Setting, chosen, efforts};
use crate::agents::chosen_agent;
use crate::conversation::Conversation;
use crate::message::{Message, UNDER};
use crate::notices::{Entry, Facts};
use crate::routes::{gone, is_its_own};
use crate::run::{Kept, Underway};
use crate::{Chat, store};

/// How many proposals an account keeps: the newest.
const KEPT: usize = 50;
/// What stands for the agent's own model or thinking level.
const DEFAULT: &str = "default";
/// The event of a page that shows them.
const CHANGED: &str = "asked-settings";

/// A setting that can be proposed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(try_from = "String", into = "&'static str")]
pub(crate) enum Name {
    Language,
    Timezone,
    Model(Kind),
    Thinking(Kind),
    Sleep,
    Switch(Toggle),
}

/// One of them, and what it is to be.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
struct Change {
    name: Name,
    /// `default` is the agent's own model or thinking level.
    value: String,
    /// The agent that a model or a thinking level is for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    agent: Option<Agent>,
}

/// What one run proposes.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Proposal {
    run: String,
    conversation: Conversation,
    at: Time,
    changes: Vec<Change>,
    /// What became of it; `None` while it waits.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    became: Option<Became>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
enum Became {
    Set,
    No,
    /// A newer one is about the same setting.
    Replaced,
}

impl Record for Proposal {
    const KIND: &'static str = "settings-proposal";

    fn id(&self) -> &str {
        &self.run
    }
}

impl Name {
    fn all() -> impl Iterator<Item = Self> {
        let of_agents = Kind::ALL.into_iter().map(Self::Model).chain(Kind::ALL.into_iter().map(Self::Thinking));
        [Self::Language, Self::Timezone].into_iter().chain(of_agents).chain([Self::Sleep]).chain(Toggle::ALL.into_iter().map(Self::Switch))
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Language => "language",
            Self::Timezone => "timezone",
            Self::Model(Kind::Builder) => "model.builder",
            Self::Model(Kind::Assistant) => "model.assistant",
            Self::Model(Kind::Routine) => "model.routine",
            Self::Thinking(Kind::Builder) => "thinking.builder",
            Self::Thinking(Kind::Assistant) => "thinking.assistant",
            Self::Thinking(Kind::Routine) => "thinking.routine",
            Self::Sleep => "sleep",
            Self::Switch(toggle) => toggle.as_str(),
        }
    }

    /// Whether it is one of the agent that answers.
    fn is_of_agent(self) -> bool {
        matches!(self, Self::Model(_) | Self::Thinking(_))
    }
}

impl JsonSchema for Name {
    fn schema_name() -> Cow<'static, str> {
        "AskedSetting".into()
    }

    fn json_schema(_: &mut SchemaGenerator) -> Schema {
        json_schema!({ "description": "A setting that can be proposed.", "enum": Self::all().collect::<Vec<_>>() })
    }
}

impl FromStr for Name {
    type Err = String;

    fn from_str(name: &str) -> Result<Self, String> {
        Self::all().find(|one| one.as_str() == name).ok_or_else(|| format!("\"{}\" is not a setting that can be asked for", first_units(name, 40)))
    }
}

impl TryFrom<String> for Name {
    type Error = String;

    fn try_from(name: String) -> Result<Self, String> {
        name.parse()
    }
}

impl From<Name> for &'static str {
    fn from(name: Name) -> Self {
        name.as_str()
    }
}

/// How the settings stand that the account itself does not keep, or why one cannot be changed now.
struct Around {
    language: Language,
    timezone: String,
    sleep: Option<bool>,
    switches: BTreeMap<Toggle, Result<bool, Lacks>>,
}

impl Around {
    /// The language is the person's, also where they have a page account's agents work. All else is the account's.
    fn of(chat: &Chat, everyone: &Everyone<'_>, account: &str, person: &str) -> Answer<Self> {
        let sleeping = chat.workspaces.status(everyone, account)?.sleep;
        let switches = Toggle::ALL.into_iter().map(|toggle| Ok((toggle, chat.channels.toggle(everyone, account, toggle)?)));
        Ok(Self {
            language: everyone.language(person)?,
            timezone: everyone.timezone(account)?,
            sleep: sleeping.filter(|sleeping| sleeping.possible).map(|sleeping| sleeping.on),
            switches: switches.collect::<Answer<_>>()?,
        })
    }

    /// What a setting is now, or why it cannot be changed.
    fn now(&self, own: &Account<'_>, name: Name, agent: Option<Agent>) -> Answer<Result<String, &'static str>> {
        let of_agent = |kind, part: fn(Setting) -> Option<String>| {
            let Some(agent) = agent else { return Ok(Err("no AI was chosen yet: that is done on the page agent-sign-in")) };
            Ok(Ok(part(chosen(own, agent, kind)?).unwrap_or_else(|| DEFAULT.to_owned())))
        };
        Ok(match name {
            Name::Language => Ok(self.language.to_string()),
            Name::Timezone => Ok(self.timezone.clone()),
            Name::Model(kind) => return of_agent(kind, |setting| setting.model),
            Name::Thinking(kind) => return of_agent(kind, |setting| setting.effort),
            Name::Sleep => self.sleep.map(on_or_off).ok_or("this AI never sleeps on this server"),
            Name::Switch(toggle) => self.switches[&toggle].map(on_or_off).map_err(|lacks| match lacks {
                Lacks::Way => "this server has no such way to its people",
                Lacks::Pairing => "the user has paired no chat in Telegram, which they do on the page messages",
                Lacks::Address => "the user has confirmed no e-mail address, which they do on the page e-mail-address",
                Lacks::Mail => "the user gets no mail from the board: it goes together with mail.on=on",
                Lacks::Device => "the user allows notifications on no device, which they do on that device, on the page messages",
            }),
        })
    }
}

fn on_or_off(on: bool) -> String {
    if on { "on" } else { "off" }.to_owned()
}

impl Change {
    /// What an agent asks for, as it is kept.
    fn read(own: &Account<'_>, name: Name, value: &str, agent: Option<Agent>) -> Answer<Self> {
        let one_of = |all: &[&str]| {
            let known = all.contains(&value).then(|| value.to_owned());
            known.ok_or_else(|| Refusal::invalid("invalid_value", format!("{} is one of {}", name.as_str(), all.join(", "))))
        };
        let agent = agent.filter(|_| name.is_of_agent());
        let value = match (name, agent) {
            (Name::Language, _) => one_of(&Language::ALL.map(Language::as_str))?,
            (Name::Timezone, _) => {
                let unknown = || Refusal::invalid("invalid_value", "timezone is the IANA name of one, such as Europe/Berlin");
                Zone::named(value).ok_or_else(unknown)?.name().to_owned()
            }
            (Name::Model(_) | Name::Thinking(_), _) if value == DEFAULT => value.to_owned(),
            (Name::Model(_), Some(Agent::Server)) => {
                let models = Listed::of(own, Agent::Server)?;
                models.meant(value).cloned().map_or_else(|| one_of(&[models.all_called(), vec![DEFAULT]].concat()), Ok)?
            }
            (Name::Model(_), Some(agent)) => {
                let none = |why| Refusal::invalid("invalid_value", format!("{} is \"{DEFAULT}\" or a model name of {}: {why}", name.as_str(), agent.label()));
                agent.model(value).map_err(none)?.to_string()
            }
            (Name::Thinking(_), Some(agent)) => one_of(&[&[DEFAULT], efforts(agent)].concat())?,
            (Name::Model(_) | Name::Thinking(_), None) => return Err(Refusal::conflict("not_possible", "no AI was chosen yet")),
            (Name::Sleep | Name::Switch(_), _) => one_of(&["on", "off"])?,
        };
        Ok(Self { name, value, agent })
    }

    fn shown(&self, own: &Account<'_>, around: &Around) -> Answer<ChangeShown> {
        Ok(ChangeShown { change: self.clone(), now: around.now(own, self.name, self.agent)?.ok() })
    }

    /// The same for the agent that asks.
    fn told(&self, own: &Account<'_>, around: &Around) -> Answer<ChangeShown> {
        let ChangeShown { change: Self { name, value, agent }, now } = self.shown(own, around)?;
        let now = now.map(|now| told(own, name, agent, now)).transpose()?;
        Ok(ChangeShown { change: Self { name, value: told(own, name, agent, value)?, agent }, now })
    }
}

/// A value as an agent hears it: a model by what it is called to the person, to whom the agent speaks of it.
fn told(own: &Account<'_>, name: Name, agent: Option<Agent>, value: String) -> Answer<String> {
    match (name, agent) {
        (Name::Model(_), Some(agent)) => Ok(Listed::of(own, agent)?.called(&value).to_owned()),
        _ => Ok(value),
    }
}

/// It as a page shows it.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "AskedChange")]
struct ChangeShown {
    #[serde(flatten)]
    change: Change,
    /// What it changes; null when it cannot be changed any longer.
    now: Option<String>,
}

/// What a run proposes, as a page shows it.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "AskedSettings")]
struct Shown {
    at: Time,
    /// Null while it waits.
    became: Option<Became>,
    changes: Vec<ChangeShown>,
    conversation: Conversation,
    run: String,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "AllAskedSettings")]
struct AllShown {
    /// The newest first.
    proposals: Vec<Shown>,
}

impl Proposal {
    /// What there is to say about it now. One whose person changed all of that themselves is done.
    fn stands(&self, own: &Account<'_>, around: &Around) -> Answer<Option<Became>> {
        if self.became.is_some() {
            return Ok(self.became);
        }
        Ok(self.is_there(own, around)?.then_some(Became::Set))
    }

    /// The settings are what it proposed.
    fn is_there(&self, own: &Account<'_>, around: &Around) -> Answer<bool> {
        for change in &self.changes {
            let now = around.now(own, change.name, change.agent)?;
            let goes_with_mail = change.name == Name::Switch(Toggle::MailAssistant) && self.is_to_be(Name::Switch(Toggle::MailOn), "on");
            if now.is_err() && !goes_with_mail || now.is_ok_and(|now| now != change.value) {
                return Ok(false);
            }
        }
        Ok(true)
    }

    fn is_to_be(&self, name: Name, value: &str) -> bool {
        self.changes.iter().any(|change| change.name == name && change.value == value)
    }

    fn shown(&self, own: &Account<'_>, around: &Around) -> Answer<Shown> {
        let changes = self.changes.iter().map(|change| change.shown(own, around)).collect::<Answer<_>>()?;
        Ok(Shown { at: self.at, became: self.stands(own, around)?, changes, conversation: self.conversation.clone(), run: self.run.clone() })
    }
}

pub(crate) fn of(chat: &Chat) -> Routes {
    Routes::new()
        .at("/api/workspace/settings", Who::WORKSPACE, routing::get(read).with_state(chat.clone()))
        .at("/api/workspace/runs/{run}/settings", Who::WORKSPACE, routing::post(ask).with_state(chat.clone()))
        .at("/api/chat/settings", Who::PERSON, get(all).with_state(chat.clone()))
        .at("/api/chat/settings/{run}", Who::PERSON, post(answer).with_state(chat.clone()))
}

/// The run that asks, as an agent answers its person in a chat.
fn run_of(caller: &Caller) -> Answer<&str> {
    match &caller.by {
        By::Run(run) if !matches!(run.kind, RunKind::Routine(_)) => Ok(&run.id),
        _ => Err(Refusal::forbidden("run_token_required", "settings are for a run in a chat, with its run token")),
    }
}

/// For an agent: how the settings stand that it may propose to change, what each can be, and the pages it can hand over.
async fn read(State(chat): State<Chat>, caller: Caller) -> Answer<Json<Value>> {
    let run = run_of(&caller)?.to_owned();
    let around = chat.around_run(&caller, &run).await?;
    let look = chat.kit.look(&caller.account, move |own| {
        let agent = chosen_agent(own)?;
        let settings = Name::all().map(|name| {
            let mut shown = json!({ "name": name });
            match around.now(own, name, agent)? {
                Ok(now) => shown["now"] = json!(told(own, name, agent, now)?),
                Err(why) => shown["not"] = json!(why),
            }
            match (name, agent) {
                (Name::Model(kind), Some(agent)) => {
                    let models = Listed::of(own, agent)?;
                    shown["default"] = json!(models.without_choice(agent, kind).as_deref().map(|model| models.called(model)));
                    shown["choices"] = json!(models.all_called());
                }
                (Name::Thinking(_), Some(agent)) => shown["choices"] = json!(efforts(agent)),
                (Name::Language, _) => shown["choices"] = json!(Language::ALL),
                (Name::Sleep | Name::Switch(_), _) => shown["choices"] = json!(["on", "off"]),
                _ => {}
            }
            Ok(shown)
        });
        let settings = settings.collect::<Answer<Vec<_>>>()?;
        let pages = PAGES.map(|(page, what)| json!({ "page": page, "what": what }));
        Ok(Json(json!({ "agent": agent, "settings": settings, "pages": pages })))
    });
    look.await
}

/// What a run asks for. It is one thing at a time.
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Asks {
    /// Changes of settings, by their names. What this run proposed before stays, but for what is named again.
    Set(Map<String, Value>),
    /// The name of a key that its person is to type.
    Key(String),
    /// A page of the settings.
    Open(String),
}

async fn ask(State(chat): State<Chat>, caller: Caller, Path(run): Path<String>, sent: Sent) -> Answer<(StatusCode, Json<Value>)> {
    is_its_own(&caller, &run, "settings are proposed by a run, with its run token")?;
    run_of(&caller)?;
    let answer = match sent.json(4 * 1024).await? {
        Asks::Set(settings) => chat.proposes_settings(&caller, run, settings).await?,
        Asks::Key(name) => chat.asks_for_key(&caller, run, &name).await?,
        Asks::Open(page) => {
            let unknown = || Refusal::invalid("unknown_page", format!("the pages of the settings are {}", PAGES.map(|(page, _)| page).join(", ")));
            let page = SettingsPage::try_from(page).map_err(|_| unknown())?;
            chat.puts_under(&caller, run, move |kept| one_more(&mut kept.under.pages, page, "pages")).await?
        }
    };
    Ok((StatusCode::CREATED, Json(answer)))
}

/// Adds one to what stands under an answer, unless it stands there already.
fn one_more<T: PartialEq>(all: &mut Vec<T>, one: T, what: &str) -> Answer<()> {
    if !all.contains(&one) {
        if all.len() >= UNDER {
            return Err(Refusal::conflict("too_many", format!("at most {UNDER} {what} stand under an answer")));
        }
        all.push(one);
    }
    Ok(())
}

/// What an agent hears of what it asks. Where its person wrote from elsewhere, it has to say that all of this waits on
/// their board.
fn asked(message: Option<Message>) -> Value {
    let mut answer = json!({ "shown": true });
    if let Some(channel) = message.and_then(|message| message.channel) {
        answer["channel"] = json!(channel);
    }
    answer
}

impl Chat {
    /// What the account does not keep itself, for the person whom a run is for.
    async fn around_run(&self, caller: &Caller, run: &str) -> Answer<Around> {
        let run = run.to_owned();
        let person = self.kit.look(&caller.account, move |own| match Underway::of(own)?.take_going(&run) {
            Some((kept, _)) => Ok(kept.person(own.id())),
            None => Err(gone(own, &run)?),
        });
        self.around(&caller.account, person.await?).await
    }

    async fn around(&self, account: &Arc<str>, person: String) -> Answer<Around> {
        let (chat, account) = (self.clone(), Arc::clone(account));
        self.kit.look_at_all(move |everyone| Around::of(&chat, everyone, &account, &person)).await
    }

    /// Changes what stands under the answer of a run that goes.
    async fn puts_under(&self, caller: &Caller, run: String, put: impl FnOnce(&mut Kept) -> Answer<()> + Send + 'static) -> Answer<Value> {
        let change = self.kit.change_as(caller, move |own| {
            let Some((mut kept, message)) = Underway::of(own)?.take_going(&run) else { return Err(gone(own, &run)?) };
            put(&mut kept)?;
            store::keep_run(own, &kept)?;
            Ok(asked(message))
        });
        change.await
    }

    async fn proposes_settings(&self, caller: &Caller, run: String, settings: Map<String, Value>) -> Answer<Value> {
        if settings.is_empty() {
            return Err(Refusal::invalid("invalid_body", "set names at least one setting"));
        }
        let mut wanted = Vec::new();
        for (name, value) in settings {
            let name: Name = name.parse().map_err(|why| {
                let all = Name::all().map(Name::as_str).collect::<Vec<_>>().join(", ");
                Refusal::invalid("unknown_setting", format!("{why}; these can: {all}. For anything else hand over the page of the settings where it is decided"))
            })?;
            let value = value.as_str().ok_or_else(|| Refusal::invalid("invalid_value", format!("{} is a text", name.as_str())))?.to_owned();
            wanted.push((name, value));
        }
        let around = self.around_run(caller, &run).await?;
        let chat = self.clone();
        let change = self.kit.change_as(caller, move |own| {
            let Some((mut kept, message)) = Underway::of(own)?.take_going(&run) else { return Err(gone(own, &run)?) };
            let agent = chosen_agent(own)?;
            let mut changes = wanted.iter().map(|(name, value)| Change::read(own, *name, value, agent)).collect::<Answer<Vec<_>>>()?;
            // What it proposed before still holds.
            let before = own.get::<Proposal>(&run)?.filter(|proposal| proposal.became.is_none()).map(|proposal| proposal.changes).unwrap_or_default();
            let mut proposal = Proposal { run: run.clone(), conversation: kept.run.conversation.clone(), at: own.now(), changes: before, became: None };
            proposal.changes.retain(|old| changes.iter().all(|new| new.name != old.name));
            let named = changes.clone();
            proposal.changes.append(&mut changes);
            proposal.changes.sort_by_key(|change| change.name);
            for change in &named {
                let name = change.name.as_str();
                match around.now(own, change.name, change.agent)? {
                    Ok(now) if now == change.value => return Err(Refusal::conflict("same_value", format!("{name} is {} already", told(own, change.name, change.agent, now)?))),
                    Err(_) if change.name == Name::Switch(Toggle::MailAssistant) && proposal.is_to_be(Name::Switch(Toggle::MailOn), "on") => {}
                    Err(why) => return Err(Refusal::conflict("not_possible", format!("{name} cannot be changed: {why}"))),
                    Ok(_) => {}
                }
            }
            chat.replaces(own, &proposal)?;
            own.put(&proposal)?;
            kept.under.settings = true;
            store::keep_run(own, &kept)?;
            chat.settings_asked(own);

            let mut answer = asked(message);
            answer["changes"] = json!(proposal.changes.iter().map(|change| change.told(own, &around)).collect::<Answer<Vec<_>>>()?);
            // An account may have more models than any list has, so such a name is taken, and told.
            let mut unlisted = Vec::new();
            for change in named.iter().filter(|change| matches!(change.name, Name::Model(_)) && change.value != DEFAULT) {
                if let Some(agent) = change.agent
                    && !Listed::of(own, agent)?.names.contains(&change.value)
                {
                    unlisted.push(change.value.clone());
                }
            }
            if !unlisted.is_empty() {
                answer["unlisted"] = json!(unlisted);
            }
            Ok(answer)
        });
        change.await
    }

    /// Of several that wait, only the newest decides about a setting. Those that are long ago are forgotten.
    fn replaces(&self, own: &Own<'_>, by: &Proposal) -> Answer<()> {
        let mut all: Vec<_> = own.all::<Proposal>()?.into_iter().filter(|one| one.run != by.run).collect();
        all.sort_by_key(|one| std::cmp::Reverse(one.at));
        for (at, one) in all.iter_mut().enumerate() {
            if at + 1 >= KEPT {
                own.delete::<Proposal>(&one.run)?;
                continue;
            }
            let is_new = |old: &Change| by.changes.iter().any(|new| new.name == old.name);
            if one.became.is_some() || !one.changes.iter().any(is_new) {
                continue;
            }
            // What else it is about still waits.
            if one.changes.iter().all(is_new) {
                one.became = Some(Became::Replaced);
            } else {
                one.changes.retain(|old| !is_new(old));
            }
            own.put(one)?;
        }
        Ok(())
    }

    fn settings_asked(&self, own: &Own<'_>) {
        self.tell(own, Event::changed(CHANGED));
        self.tell(own, Event::changed("notices"));
    }

    /// Has the page show a field for a key, which one of the person's tiles names. Only the builder may ask for one that no
    /// tile names yet, as it may be about to make that tile; the page shows no field before it is there.
    async fn asks_for_key(&self, caller: &Caller, run: String, name: &str) -> Answer<Value> {
        let name = SecretName::try_from(name).map_err(|why| Refusal::invalid("invalid_name", why.to_string()))?;
        let board = self.boards.board(&caller.account, View::Draft).await?;
        let tiles = named_by(&board, &name);
        if tiles.is_empty() && !matches!(&caller.by, By::Run(run) if run.kind == RunKind::Builder) {
            return Err(Refusal::missing("unknown_key", format!("no tile of the user's names the key {name}, so there is nothing that it would be for")));
        }
        let mut answer = self.puts_under(caller, run, move |kept| one_more(&mut kept.under.keys, name, "keys")).await?;
        answer["tiles"] = json!(tiles);
        Ok(answer)
    }

    /// What was proposed to a person and waits for their yes, for their bell.
    pub(crate) async fn waiting_settings(&self, asker: &Asker) -> Answer<Vec<Entry>> {
        let all = self.kit.look(&asker.account, |own| Ok(own.all::<Proposal>()?.into_iter().filter(|one| one.became.is_none()).collect::<Vec<_>>())).await?;
        if all.is_empty() {
            return Ok(Vec::new());
        }
        let around = self.around(&asker.account, asker.person.to_string()).await?;
        let look = self.kit.look(&asker.account, move |own| {
            let mut waiting = Vec::new();
            for one in all {
                if one.stands(own, &around)?.is_none() {
                    let names: Vec<_> = one.changes.iter().map(|change| change.name).collect();
                    let facts = Facts::SettingsProposal { run: &one.run, conversation: &one.conversation, by: one.conversation.mode(), settings: names };
                    waiting.push(channels::Notice::waiting(format!("settings:{}", one.run), &facts).at(one.at));
                }
            }
            Ok(waiting)
        });
        look.await
    }
}

/// The tiles that name a key for one of their scripts.
fn named_by(board: &Board, key: &SecretName) -> Vec<String> {
    board.tiles.iter().filter(|(_, tile)| tile.manifest.secrets().any(|secret| secret == key)).map(|(name, _)| name.to_string()).collect()
}

fn person_of(caller: &Caller) -> String {
    caller.person().unwrap_or(&caller.account).to_string()
}

/// For a person's page: what their agents proposed, the newest first.
async fn all(State(chat): State<Chat>, caller: Caller) -> Answer<Json<AllShown>> {
    let around = chat.around(&caller.account, person_of(&caller)).await?;
    let look = chat.kit.look(&caller.account, move |own| {
        let mut all = own.all::<Proposal>()?;
        all.sort_by_key(|one| std::cmp::Reverse(one.at));
        Ok(Json(AllShown { proposals: all.iter().map(|one| one.shown(own, &around)).collect::<Answer<_>>()? }))
    });
    look.await
}

/// What a person answers. Their page has changed the settings by the time that it says so, also where it takes a yes back.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "AskedSettingsAnswer")]
struct Answered {
    set: bool,
}

async fn answer(State(chat): State<Chat>, caller: Caller, Path(run): Path<String>, sent: Body<Answered>) -> Answer<Json<Shown>> {
    let Answered { set } = sent.json(1024).await?;
    let around = chat.around(&caller.account, person_of(&caller)).await?;
    let kit = Arc::clone(&chat.kit);
    let change = kit.change_as(&caller, move |own| {
        let mut proposal = own.get::<Proposal>(&run)?.ok_or_else(|| Refusal::missing("unknown_proposal", "there is no such proposal"))?;
        match proposal.became {
            // Taken back: the settings are as they were, or otherwise, and it was not changed.
            Some(Became::Set) if !set && !proposal.is_there(own, &around)? => proposal.became = Some(Became::No),
            Some(_) => return Err(Refusal::conflict("already_answered", "this was answered already, or a newer proposal took its place")),
            None if set && !proposal.is_there(own, &around)? => return Err(Refusal::conflict("not_set", "the settings are not what was proposed")),
            None => proposal.became = Some(if set { Became::Set } else { Became::No }),
        }
        own.put(&proposal)?;
        chat.settings_asked(own);
        Ok(Json(proposal.shown(own, &around)?))
    });
    change.await
}
