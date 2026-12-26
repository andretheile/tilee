//! What reaches a person who does not look at their board, by mail, in Telegram or on their own devices, and what they say to
//! their assistant from there; and what waits for them on the board.
//!
//! Whoever wants to tell a person something says what it is and in which step it happened. The person decided which way it
//! goes; the rest is known here: how it reads on each way, how much goes there in a day, when it is tried again, and that
//! the person reads on their board what did not go.
//!
//! ```
//! # use std::sync::Arc;
//! # use tilee_channels::{Channel, Channels, Message, To};
//! # use tilee_kit::{Answer, Kit};
//! async fn watered(kit: &Arc<Kit>, channels: Channels) -> Answer<()> {
//!     let message = Message::new("The **ferns** need water.").about("Plants").of_tile("plants");
//!     kit.change_all(move |everyone| channels.tell(everyone, "anna", To::These(&[Channel::Mail, Channel::Device]), &message)).await?;
//!     Ok(())
//! }
//! ```
//!
//! What they write to their assistant in Telegram comes to whoever takes it ([`Channels::hears`]). A question can be put to
//! them there, with a button for each answer ([`Channels::ask`]).
//!
//! What waits for a person, what is broken and what is new is said by every area of its own, whenever somebody looks
//! ([`Channels::lists`]). Its devices are told of what starts to wait from the same.
//!
//! ```
//! # use tilee_channels::{Channels, Notice};
//! # use tilee_kit::live::{Event, Topic};
//! # use tilee_kit::{Answer, Kit, Own};
//! # use schemars::JsonSchema;
//! # use serde::Serialize;
//! # use std::sync::Arc;
//! /// What its entries say. The page's types have it from here.
//! #[derive(Serialize, JsonSchema)]
//! #[serde(tag = "kind", rename_all = "kebab-case", rename_all_fields = "camelCase")]
//! enum Facts {
//!     TableGrant { table: String },
//! }
//!
//! fn lists(channels: &Channels) {
//!     channels.lists(async |asker| Ok(vec![Notice::waiting("table:films", &Facts::TableGrant { table: "films".into() })]));
//! }
//!
//! /// Said whenever something of it changes: whoever shows the list asks for it again.
//! fn changed(kit: &Arc<Kit>, own: &Own<'_>) {
//!     let (live, pages) = (kit.live.clone(), Topic::Account(own.id().into()));
//!     own.after(move || live.tell(&pages, &Event::changed("notices")));
//! }
//! ```

mod again;
mod devices;
mod files;
mod links;
mod notices;
mod routes;
mod shown;
mod telegram;
mod tile_chats;
mod tile_line;
mod toggles;
mod turns;
mod waiting;
mod words;

use std::pin::Pin;
use std::sync::{Arc, OnceLock};

use schemars::JsonSchema;
use serde::Serialize;
use tilee_kit::archive::Archive;
use tilee_kit::live::{Event, Topic};
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Answer, Everyone, Kit, Refusal, Round, Routes};
use tilee_mail::{Post, Posted};
use tilee_net::{Net, Pushes};
use tilee_rules::mails::Mail;
use tilee_rules::said::Sentence;
use tilee_rules::{Language, markdown, say, text};
use tilee_storage::{Result, State};

use devices::Devices;
use files::{Along, Files, Named};
use links::Link;
use notices::Notices;
use telegram::{Goes, Telegram, What};
use waiting::Waiting;

pub use files::{FILES_MOST, FileNotSent, FileRef, GivenFile, KnownFile};
pub use links::Channel;
pub use notices::{Asker, Notice, NoticeTile};
pub use telegram::{Answered, Fetched, Pressed, Question, Said, SentFile};
pub use tile_chats::TileChat;
pub use tile_line::TileLine;
pub use tilee_net::Button;
pub use toggles::{Lacks, Toggle};

/// What is said on a channel has at most so many characters, counted as Telegram does.
const MOST: usize = 4000;

/// The ways to people. Clones are the same ones.
#[derive(Clone)]
pub struct Channels(Arc<Inner>);

struct Inner {
    shared: Arc<Shared>,
    post: Post,
    /// `None` where the operator set up no bot.
    telegram: Option<Arc<Telegram>>,
    /// `None` where the operator switched it off, or no browser would do it.
    on_devices: Option<OnDevices>,
}

struct OnDevices {
    devices: Arc<Devices>,
    /// Looks at what waits to go.
    round: Round,
    waiting: Arc<Waiting>,
}

type Later<T> = Pin<Box<dyn Future<Output = Answer<T>> + Send>>;
type Titles = Box<dyn Fn(Arc<str>, Option<String>, Language) -> Later<Option<String>> + Send + Sync>;

/// What each way needs besides itself.
struct Shared {
    kit: Arc<Kit>,
    /// The ways that the server has.
    ways: Vec<Channel>,
    notices: Notices,
    titles: OnceLock<Titles>,
    files: OnceLock<Files>,
}

/// Something that a person is to be told.
#[derive(Clone, Debug, Default)]
pub struct Message {
    text: String,
    about: Option<String>,
    tile: Option<String>,
    said_in: Option<(String, String)>,
    run: Option<Arc<str>>,
    along: Along,
}

impl Message {
    /// `text` is Markdown. Where it names one of the person's files, they read what that is called.
    pub fn new(text: impl Into<String>) -> Self {
        Self { text: text.into(), ..Self::default() }
    }

    /// What stands above it, such as the title of the routine that it comes from.
    #[must_use]
    pub fn about(self, title: impl Into<String>) -> Self {
        Self { about: Some(title.into()), ..self }
    }

    /// The tile it is about, as the person's board names it: their own, or `@anna/plants`.
    #[must_use]
    pub fn of_tile(self, tile: impl Into<String>) -> Self {
        Self { tile: Some(tile.into()), ..self }
    }

    /// The chat about a tile that it was said in, instead of the one with the board's assistant.
    #[must_use]
    pub fn said_in(self, chat: &TileChat) -> Self {
        Self { said_in: Some((chat.tile.to_string(), chat.title.clone())), ..self }
    }

    /// The run that says it.
    #[must_use]
    pub fn by_run(self, run: impl Into<Arc<str>>) -> Self {
        Self { run: Some(run.into()), ..self }
    }

    /// These files go along: [`FILES_MOST`] at most, which the assistant gave in a chat.
    #[must_use]
    pub fn with_files(self, files: Vec<FileRef>) -> Self {
        Self { along: Along::These(files), ..self }
    }

    /// The files that the text names go along, as far as they are there still.
    #[must_use]
    pub fn with_named_files(self) -> Self {
        Self { along: Along::TheNamed, ..self }
    }

    fn title(&self) -> Option<&str> {
        self.about.as_deref().or(self.said_in.as_ref().map(|(_, title)| &title[..]))
    }

    fn tile_chat(&self) -> Option<Arc<str>> {
        self.said_in.as_ref().map(|(tile, _)| tile[..].into())
    }
}

/// Where a message goes.
#[derive(Clone, Copy, Debug)]
pub enum To<'a> {
    /// The ways that the person chose for just this, of those that they have.
    These(&'a [Channel]),
    /// Wherever the person lets their assistant write to them.
    WhereverAssistantMay,
}

/// What became of a message on one way. It is a part of the answer to `bin/board tell` as it is (`TellResponse`).
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Went {
    pub channel: Channel,
    pub sent: bool,
    /// `None` when it goes, which it does as soon as the step is kept.
    #[serde(rename = "reason", skip_serializing_if = "Option::is_none")]
    pub why_not: Option<WhyNot>,
    /// The files that did not go along. The board says so too.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub files_not_sent: Vec<FileNotSent>,
    /// What is read there, as Markdown that names the files.
    #[serde(skip)]
    pub text: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WhyNot {
    /// As much went there today as may in a day.
    DailyLimit,
    /// The server does not have it now, or the person does not.
    NotAvailable,
    /// The person has no confirmed e-mail address.
    NoAddress,
}

/// The files that did not go along with a message that went, or why it did not go.
type Gone = std::result::Result<Vec<FileRef>, WhyNot>;

/// Who asks a person something.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AskedBy {
    /// Somebody who shares a tile with them. They can switch such questions off.
    Others,
    /// Their own assistant, which has prepared something for them to send.
    TheirAssistant,
}

/// News: there is something for the person to read on their board, in the chat that it concerns, such as that a message did
/// not reach them.
#[derive(Clone, Debug, PartialEq)]
pub struct Remark {
    pub account: Arc<str>,
    pub channel: Channel,
    pub sentence: Sentence,
    /// The run whose message it was.
    pub run: Option<Arc<str>>,
    /// The tile whose chat that is, if it is there still, or `None` for the one with the board's assistant.
    pub tile_chat: Option<Arc<str>>,
}

/// News: nothing reaches the person's phone any longer ([`Channels::reaches_phone`]).
#[derive(Clone, Debug, PartialEq)]
pub struct PhoneGone {
    pub account: Arc<str>,
}

/// What becomes of an account's chats about tiles in Telegram when an archive replaces them. It looks at them, so it comes
/// before the area that has these chats.
#[must_use]
pub fn archive() -> Archive {
    Archive::new().with::<telegram::Replaced>()
}

impl Channels {
    /// As the operator set them up. A hub without accounts has none.
    pub fn open(kit: &Arc<Kit>, env: &Env, net: &Net, post: &Post) -> std::result::Result<Self, Wrong> {
        let bot = telegram::bot(kit, env, net)?;
        let origin = &kit.settings.origin;
        let has_devices = env.switch("DEVICE_NOTIFICATIONS", true)? && !kit.settings.is_local() && origin.is_secure();
        let pushes = has_devices.then(|| Pushes::open(&kit.settings.data_dir, origin.as_str(), net.clone())).transpose();
        let pushes = pushes.map_err(|error| Wrong(format!("the key for notifications on devices cannot be used: {error}")))?;
        let has = |way: &Channel| match way {
            Channel::Telegram => bot.is_some(),
            Channel::Mail => post.is_set_up(),
            Channel::Device => pushes.is_some(),
        };
        let ways: Vec<_> = Channel::ALL.into_iter().filter(has).collect();
        for way in &ways {
            match way {
                Channel::Telegram => kit.offers("telegram"),
                Channel::Device => kit.offers("devices"),
                Channel::Mail => {}
            }
        }
        let shared = Arc::new(Shared { kit: Arc::clone(kit), ways, notices: Notices::default(), titles: OnceLock::new(), files: OnceLock::new() });
        let telegram = bot.map(|bot| Telegram::begin(&shared, bot));
        let on_devices = pushes.map(|pushes| {
            let (devices, round) = Devices::begin(&shared, pushes);
            let waiting = Waiting::begin(&shared, &devices, round.clone());
            OnDevices { devices, round, waiting }
        });
        Ok(Self(Arc::new(Inner { shared, post: post.clone(), telegram, on_devices })))
    }

    /// What a person sets in Settings, Notifications, and the list behind the bell.
    #[must_use]
    pub fn routes(&self) -> Routes {
        if self.0.shared.kit.settings.is_local() { Routes::new() } else { routes::routes(self) }
    }

    /// Tells a person something, in the step in which it happened, on each way that is meant. Where it does not go although
    /// the person has it, their board says why. 409 `no_channel` when an assistant may write to them nowhere, and 404
    /// `unknown_file` for a file that is not there.
    pub fn tell(&self, everyone: &Everyone<'_>, person: &str, to: To<'_>, message: &Message) -> Answer<Vec<Went>> {
        let files = self.0.shared.files_along(everyone, person, message)?;
        let to = match to {
            To::These(channels) => channels.to_vec(),
            To::WhereverAssistantMay => self.where_assistant_may(everyone, person)?,
        };
        let is_served = everyone.state(person)? == State::Served;
        let mut text = cut(&message.text, everyone.language(person)?);
        if let Along::These(_) = message.along
            && !files.is_empty()
        {
            text = format!("{text}\n\n{}", files.iter().map(|(file, _)| file.to_string()).collect::<Vec<_>>().join(" "));
        }
        let message = &Message { text: self.0.shared.with_names(everyone, person, &message.text)?, ..message.clone() };
        let mut went = Vec::new();
        for channel in to {
            let is_there = is_served && self.0.shared.has(everyone, person, channel)?;
            let gone = if is_there { self.go(everyone, person, channel, message, &files)? } else { Err(WhyNot::NotAvailable) };
            let files_not_sent = gone.iter().flatten().map(|file| FileNotSent { file: file.clone(), reason: WhyNot::DailyLimit }).collect();
            went.push(Went { channel, sent: gone.is_ok(), why_not: gone.err(), files_not_sent, text: text.clone() });
        }
        Ok(went)
    }

    fn where_assistant_may(&self, everyone: &Everyone<'_>, person: &str) -> Answer<Vec<Channel>> {
        let mut channels = Vec::new();
        for channel in Channel::ALL {
            if self.0.shared.has(everyone, person, channel)? && Link::of(everyone, person, channel)?.is_some_and(|link| link.assistant) {
                channels.push(channel);
            }
        }
        if channels.is_empty() {
            return Err(Refusal::conflict("no_channel", "the user has switched on no channel for what the assistant tells; nothing was sent, so say it in your answer"));
        }
        Ok(channels)
    }

    fn go(&self, everyone: &Everyone<'_>, person: &str, channel: Channel, message: &Message, files: &[Named]) -> Result<Gone> {
        let gone = match channel {
            Channel::Mail => self.write(everyone, person, message, files)?,
            Channel::Device => self.notify(everyone, person, message)?,
            Channel::Telegram => self.write_in_chat(everyone, person, message, files)?,
        };
        let remark = |sentence| Remark { account: person.into(), channel, sentence, run: message.run.clone(), tile_chat: message.tile_chat() };
        let why_not = match &gone {
            Ok(without) => {
                for (_, name) in files.iter().filter(|(file, _)| without.contains(file)) {
                    self.0.shared.remark(everyone, remark(say!("channel.telegram.file_daily_limit", name = &name[..], n = links::A_DAY)));
                }
                return Ok(gone);
            }
            Err(why_not) => *why_not,
        };
        let sentence = match (channel, why_not) {
            (Channel::Telegram, _) => say!("channel.telegram.daily_limit", n = links::A_DAY),
            (Channel::Mail, WhyNot::DailyLimit) => say!("channel.mail.daily_limit", n = links::A_DAY),
            (Channel::Mail, WhyNot::NotAvailable) => say!("channel.mail.not_available"),
            (Channel::Mail, WhyNot::NoAddress) => say!("channel.mail.no_address"),
            (Channel::Device, WhyNot::DailyLimit) => say!("channel.device.daily_limit", n = links::A_DAY),
            (Channel::Device, _) => say!("channel.device.not_available"),
        };
        self.0.shared.remark(everyone, remark(sentence));
        Ok(gone)
    }

    fn write(&self, everyone: &Everyone<'_>, person: &str, message: &Message, files: &[Named]) -> Result<Gone> {
        if everyone.address(person)?.is_none() {
            return Ok(Err(WhyNot::NoAddress));
        }
        if links::sent_today(everyone, person, Channel::Mail)? >= links::A_DAY {
            return Ok(Err(WhyNot::DailyLimit));
        }
        let language = everyone.language(person)?;
        let text = cut(&files::below_mail(markdown::plain(&message.text), files, language), language);
        Ok(match self.0.post.tell(everyone, person, &Mail::Told { about: message.title(), text: &text })? {
            Posted::Yes => {
                links::count(everyone, person, Channel::Mail)?;
                Ok(Vec::new())
            }
            Posted::NoAddress => Err(WhyNot::NoAddress),
            Posted::NotNow | Posted::Full(_) => Err(WhyNot::NotAvailable),
        })
    }

    fn write_in_chat(&self, everyone: &Everyone<'_>, person: &str, message: &Message, files: &[Named]) -> Result<Gone> {
        let text = match &message.about {
            Some(title) => &format!("{title}\n\n{}", message.text),
            None => &message.text,
        };
        let (text, tile) = (cut(text, everyone.language(person)?), message.tile_chat());
        let in_chat = |what| self.say_in_chat(everyone, person, &Goes { what, tile: tile.as_deref(), topic: None });
        let follows = match in_chat(What::Told(&text))? {
            Ok(text) => text,
            Err(why_not) => return Ok(Err(why_not)),
        };
        // Each is a message of its own.
        let mut without = Vec::new();
        for (file, _) in files {
            if in_chat(What::File { file, follows })?.is_err() {
                without.push(file.clone());
            }
        }
        Ok(Ok(without))
    }

    /// Has something go into a person's chat with the bot. Gives its number.
    fn say_in_chat(&self, everyone: &Everyone<'_>, person: &str, goes: &Goes<'_>) -> Result<std::result::Result<i64, WhyNot>> {
        let (Some(telegram), Some(chat)) = (&self.0.telegram, telegram::chat_of(everyone, person)?) else { return Ok(Err(WhyNot::NotAvailable)) };
        Ok(telegram.queue(everyone, person, chat, goes)?.ok_or(WhyNot::DailyLimit))
    }

    fn notify(&self, everyone: &Everyone<'_>, person: &str, message: &Message) -> Result<Gone> {
        let tile = message.tile.clone().or_else(|| message.tile_chat().map(|tile| tile.to_string()));
        let said = devices::Said {
            kind: if message.about.is_some() { devices::Kind::Routine } else { devices::Kind::Tell },
            title: message.title().map(Into::into),
            opens: tile.as_deref().map_or_else(|| "/".to_owned(), words::place_of),
            widget: tile,
            body: markdown::plain(&message.text),
            said_in: message.tile_chat().map_or_else(|| "assistant".to_owned(), |tile| format!("assistant:{tile}")),
        };
        Ok(self.say_on_devices(everyone, person, said, true)?.map_or(Ok(Vec::new()), Err))
    }

    /// Says something on a person's devices. When it cannot go in the end, their board says so if they were told it there.
    fn say_on_devices(&self, everyone: &Everyone<'_>, person: &str, said: devices::Said, is_told: bool) -> Result<Option<WhyNot>> {
        let Some(OnDevices { devices, round, .. }) = &self.0.on_devices else { return Ok(Some(WhyNot::NotAvailable)) };
        if !links::count(everyone, person, Channel::Device)? {
            return Ok(Some(WhyNot::DailyLimit));
        }
        devices.say(everyone, person, said, is_told)?;
        let round = round.clone();
        everyone.after(move || _ = round.soon());
        Ok(None)
    }

    /// Whether what tiles say can reach a person's phone: in their chat with the bot, or on a device.
    pub fn reaches_phone(&self, everyone: &Everyone<'_>, person: &str) -> Result<bool> {
        self.0.shared.reaches_phone(everyone, person)
    }

    /// Shows a line that a tile says for today on a person's phone. Their board says nothing about one that does not go;
    /// `false` when it goes nowhere.
    pub fn show_line(&self, everyone: &Everyone<'_>, person: &str, line: &TileLine<'_>) -> Result<bool> {
        if everyone.state(person)? != State::Served {
            return Ok(false);
        }
        let language = everyone.language(person)?;
        let framed = line.framed(language);
        // Nobody else puts a link into what the hub says there.
        let in_chat = self.0.shared.has(everyone, person, Channel::Telegram)? && !telegram::makes_link(&framed);
        let is_in_chat = in_chat && self.say_in_chat(everyone, person, &What::OfHub(&framed).into())?.is_ok();
        if !self.0.shared.has(everyone, person, Channel::Device)? {
            return Ok(is_in_chat);
        }
        let (title, body, opens) = (Some(line.above(language)), line.text.to_owned(), words::place_of(line.tile));
        let said = devices::Said { kind: devices::Kind::Line, title, widget: None, body, opens, said_in: "assistant".into() };
        Ok(self.say_on_devices(everyone, person, said, false)?.is_none() || is_in_chat)
    }

    /// Puts a question to a person in their chat with the bot, by its id. What it says is asked when it goes
    /// ([`Self::asks`]). `false` when it does not go there: such a question waits on their board as well, which says nothing
    /// of it.
    pub fn ask(&self, everyone: &Everyone<'_>, person: &str, question: &str, by: AskedBy) -> Result<bool> {
        if everyone.state(person)? != State::Served {
            return Ok(false);
        }
        let is_wanted = by == AskedBy::TheirAssistant || Link::of(everyone, person, Channel::Telegram)?.is_some_and(|link| link.asks.is_on());
        Ok(is_wanted && self.say_in_chat(everyone, person, &What::Question(question).into())?.is_ok())
    }

    /// Has an area have the questions that are put to people. `says` is what one says to a person now, or `None` when there
    /// is nothing to answer any more. `pressed` does what a press is for, and is `None` for what is no button of a question.
    /// Until this is said, no question goes.
    pub fn asks<S, P>(&self, says: impl Fn(Arc<str>, String) -> S + Send + Sync + 'static, pressed: impl Fn(Pressed) -> P + Send + Sync + 'static)
    where
        S: Future<Output = Answer<Option<Question>>> + Send + 'static,
        P: Future<Output = Answer<Option<Answered>>> + Send + 'static,
    {
        if let Some(telegram) = &self.0.telegram {
            telegram.asks(Box::new(move |person, question| Box::pin(says(person, question))), pressed);
        }
    }

    /// Has an area have the files that assistants give. `find` says what a file of an account is called, and `read` brings
    /// it. Until this is said, no file goes along with a message.
    pub fn files<F: Future<Output = Answer<Option<GivenFile>>> + Send + 'static>(
        &self,
        find: impl Fn(&Everyone<'_>, &str, &FileRef) -> Result<Option<KnownFile>> + Send + Sync + 'static,
        read: impl Fn(Arc<str>, FileRef) -> F + Send + Sync + 'static,
    ) {
        let files = Files { find: Box::new(find), read: Box::new(move |account, file| Box::pin(read(account, file))) };
        if self.0.shared.files.set(files).is_ok()
            && let Some(telegram) = &self.0.telegram
        {
            telegram.begin_files();
        }
    }

    /// Has the chat take what people say to their assistants away from the board, and answer what the person is told at once,
    /// as Markdown. Until then all of it waits. An answer that takes time is told to them when it is there ([`Self::tell`]). The person hears why it was
    /// refused by its code; for a workspace that is not connected, it comes again for a while.
    pub fn hears<F: Future<Output = Answer<Option<String>>> + Send + 'static>(&self, hears: impl Fn(Said) -> F + Send + Sync + 'static) {
        if let Some(telegram) = &self.0.telegram {
            telegram.hears(hears);
        }
    }

    /// A chat about a tile was removed. What was to be said in it goes nowhere, and its topic is called removed.
    pub fn tile_chat_removed(&self, everyone: &Everyone<'_>, account: &str, chat: &TileChat) -> Result<()> {
        if let Some(telegram) = &self.0.telegram {
            telegram.tile_chat_removed(everyone, account, chat)?;
        }
        Ok(())
    }

    /// Opens the topic of a chat about a tile in Telegram, if it has one, for the person whose chat it is.
    #[must_use]
    pub fn address_of_topic(&self, chat: &TileChat) -> Option<String> {
        self.0.telegram.as_ref()?.address_of(chat)
    }

    /// Has an area say what there is of its own for a person's list: what waits for them, what is broken, what is new. It is
    /// asked whenever somebody looks, and also when something may have begun to wait.
    pub fn lists<F, L>(&self, lists: impl Fn(Asker) -> L + Send + Sync + 'static)
    where
        F: JsonSchema + 'static,
        L: Future<Output = Answer<Vec<Notice<F>>>> + Send + 'static,
    {
        self.0.shared.notices.add(lists);
    }

    /// Something that a person may have put away is over. It is there again when it happens again with the same key.
    pub fn is_over(everyone: &Everyone<'_>, account: &str, key: &str) -> Result<()> {
        notices::over(everyone, account, key)
    }

    /// Has the boards say what a tile is called now, or a board without a tile, for an account and in a language. `None` for
    /// a tile that is not there, and for a board that nobody gave a title.
    pub fn titles<F: Future<Output = Answer<Option<String>>> + Send + 'static>(&self, titles: impl Fn(Arc<str>, Option<String>, Language) -> F + Send + Sync + 'static) {
        // Only the first who says it is asked.
        let _ = self.0.shared.titles.set(Box::new(move |account, tile, language| Box::pin(titles(account, tile, language))));
    }
}

impl Shared {
    /// Tells the account's pages that its channels changed, and with them the board: the menu of a tile offers its lines for
    /// the phone while something reaches that.
    fn changed(&self, everyone: &Everyone<'_>, account: &str) {
        let (live, pages) = (self.kit.live.clone(), Topic::Account(account.into()));
        everyone.after(move || ["channels", "board"].into_iter().for_each(|what| live.tell(&pages, &Event::changed(what))));
    }

    fn remark(&self, everyone: &Everyone<'_>, remark: Remark) {
        let kit = Arc::clone(&self.kit);
        everyone.after(move || kit.tell(&remark));
    }

    /// Whether the server has this way and the person switched it on.
    fn has(&self, everyone: &Everyone<'_>, person: &str, channel: Channel) -> Result<bool> {
        Ok(self.ways.contains(&channel) && Link::of(everyone, person, channel)?.is_some())
    }

    fn reaches_phone(&self, everyone: &Everyone<'_>, person: &str) -> Result<bool> {
        Ok(self.has(everyone, person, Channel::Telegram)? || self.has(everyone, person, Channel::Device)?)
    }

    /// One of a person's ways to their phone went, which may have been the last.
    fn phone_way_gone(&self, everyone: &Everyone<'_>, account: &str) -> Result<()> {
        if !self.reaches_phone(everyone, account)? {
            let (kit, gone) = (Arc::clone(&self.kit), PhoneGone { account: account.into() });
            everyone.after(move || kit.tell(&gone));
        }
        Ok(())
    }

    async fn title(&self, account: Arc<str>, tile: Option<String>, language: Language) -> Option<String> {
        // One that cannot be read now has none.
        self.titles.get()?(account, tile, language).await.ok()?
    }
}

/// A text for a channel. One that is too long ends with a line that says where the rest is.
fn cut(said: &str, language: Language) -> String {
    if text::units(said) <= MOST {
        return said.to_owned();
    }
    let rest = match language {
        Language::En => "[…] The rest is on the board.",
        Language::De => "[…] Der Rest steht auf dem Board.",
    };
    format!("{}\n\n{rest}", text::first_units(said, MOST - text::units(rest) - 2).trim_end())
}
