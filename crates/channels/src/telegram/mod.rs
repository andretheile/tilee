//! The server's bot in Telegram. A person pairs their private chat with it with their account. What they write there goes to
//! their assistant, and what is said to them goes there.
//!
//! What comes is taken in one step with the number from which the bot listens on, and what goes waits in a table, so a hub
//! that ends in between neither loses a message nor passes one on twice.

mod files;
mod inbox;
mod links;
mod listening;
mod outbox;
mod pairing;
mod questions;
mod topics;
mod words;

use std::net::Ipv6Addr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::Duration;

use tilee_kit::limits::Rate;
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Everyone, Kit};
use tilee_net::{Bot, BotSettings, Net, Place, Url, Words};
use tilee_rules::passed_files::ATTACHED_MAX_BYTES;
use tilee_storage::Result;

use crate::Shared;
use crate::turns::Turns;
use files::Served;
pub use inbox::{Fetched, Said, SentFile};
pub use links::makes_link;
pub use outbox::{Goes, What};
use pairing::Codes;
pub use pairing::{Code, chat_of, open_until};
pub use questions::{Answered, Pressed, Question};
use questions::{Presses, Says};
pub use topics::Replaced;

/// The rounds.
const OUTBOX: &str = "telegram";
const FILES: &str = "telegram-files";
const PRESSES: &str = "telegram-presses";
const INBOX: &str = "telegram-inbox";
const TOPICS: &str = "telegram-topics";

/// The largest file that a person may send to their assistant.
const FILE_MOST: usize = ATTACHED_MAX_BYTES as usize;
/// How many chats that nobody paired are answered in a minute, all together.
const STRANGERS_A_MINUTE: usize = 30;
/// How long a message waits for a workspace that is just starting.
const OFFLINE: Duration = Duration::from_secs(2 * 60);
const AGAIN: Duration = Duration::from_secs(2);

pub struct Telegram {
    shared: Arc<Shared>,
    bot: Bot,
    itself: Mutex<Itself>,
    codes: Codes,
    strangers: Rate<()>,
    /// How long a message waits for a workspace that is not there.
    offline: Duration,
    /// After which time one for a workspace that is not there is tried again.
    again: Duration,
    /// The messages of an account are passed on in their order.
    turns: Turns,
    served: Mutex<Served>,
    questions: OnceLock<Says>,
    presses: Arc<Presses>,
}

/// What Telegram says of the bot.
#[derive(Clone, Default)]
pub struct Itself {
    /// `None` until it was asked.
    pub name: Option<Arc<str>>,
    /// Whether its private chats have topics.
    pub topics: bool,
}

/// The bot as the operator set it up, if they did.
pub fn bot(kit: &Kit, env: &Env, net: &Net) -> std::result::Result<Option<Bot>, Wrong> {
    if let Some(name) = ["TELEGRAM_TOKEN", "TELEGRAM_BOT_TOKEN"].into_iter().find(|name| env.get(name).is_some()) {
        let why = "the bot's token is never in the environment. Put it into a file and name the file in TELEGRAM_TOKEN_FILE (docs/running-a-server.md, \"Telegram\")";
        return Err(Wrong(format!("{name} is set: {why}")));
    }
    let Some(file) = env.get("TELEGRAM_TOKEN_FILE").filter(|_| !kit.settings.is_local()) else { return Ok(None) };
    let settings = BotSettings { token_file: PathBuf::from(file), url: address(env)?, file_most: FILE_MOST };
    let bot = Bot::new(settings, net.clone(), kit.log.clone()).map_err(|why| {
        let how = "it holds the bot's token and must be readable by the user the hub runs as (docs/running-a-server.md, \"Telegram\")";
        Wrong(format!("TELEGRAM_TOKEN_FILE {file} cannot be read by the hub's user or holds no bot token ({why}): {how}"))
    })?;
    Ok(Some(bot))
}

/// Where the Bot API is. The token is part of every request, so it goes to Telegram and nowhere else.
fn address(env: &Env) -> std::result::Result<Url, Wrong> {
    let named = env.get("TELEGRAM_API_URL").unwrap_or("https://api.telegram.org");
    let is_telegram = |url: &Url| url.as_str() == "https://api.telegram.org/";
    let is_here = |url: &Url| {
        let on_this_machine = url.host_str().is_some_and(|host| host == "127.0.0.1" || host == "localhost" || host == format!("[{}]", Ipv6Addr::LOCALHOST));
        url.scheme() == "http" && on_this_machine && url.path() == "/" && url.query().is_none() && url.username().is_empty()
    };
    let url = Url::parse(named).ok().filter(|url| is_telegram(url) || is_here(url));
    url.ok_or_else(|| Wrong(format!("TELEGRAM_API_URL must be https://api.telegram.org, or a stand-in on this machine for tests, got \"{named}\"")))
}

impl Telegram {
    /// Begins to listen, and with what waits.
    pub fn begin(shared: &Arc<Shared>, bot: Bot) -> Arc<Self> {
        let kit = &shared.kit;
        let this = Arc::new(Self {
            shared: Arc::clone(shared),
            bot,
            itself: Mutex::default(),
            codes: Codes::new(&kit.secret),
            strangers: Rate::new(STRANGERS_A_MINUTE, Duration::from_secs(60)).room_for(1),
            offline: kit.tuning.wait("telegram-offline", OFFLINE),
            again: kit.tuning.wait("telegram-offline-again", AGAIN),
            turns: Turns::default(),
            served: Mutex::default(),
            questions: OnceLock::new(),
            presses: Arc::default(),
        });
        let begins = Arc::clone(&this);
        this.at_first(move |everyone| {
            begins.itself_mut().topics = listening::had_topics(everyone)?;
            begins.drop_unknown(everyone, false)
        });
        this.begin_outbox();
        this.begin_topics();
        kit.work.stay(Arc::clone(&this).listen());
        this
    }

    /// Does something before the rounds that are begun after this.
    fn at_first(&self, first: impl FnOnce(&Everyone<'_>) -> Result<()> + Send + 'static) {
        let done = self.shared.kit.change_all(move |everyone| Ok(first(everyone)?));
        let log = self.shared.kit.log.clone();
        self.shared.kit.work.begin(async move {
            if let Err(error) = done.await {
                log.warn("telegram.outbox-failed", &[("error", &error)]);
            }
        });
    }

    pub fn itself(&self) -> Itself {
        self.itself_mut().clone()
    }

    fn itself_mut(&self) -> MutexGuard<'_, Itself> {
        self.itself.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Has one of the rounds come once this step is kept.
    fn soon(&self, everyone: &Everyone<'_>, round: &'static str) {
        let work = self.shared.kit.work.clone();
        everyone.after(move || work.soon(round));
    }

    /// Says something straight to a chat that is nobody's, once this step is kept. Nothing of it is stored, and nobody hears
    /// that it did not go.
    fn say_straight(&self, everyone: &Everyone<'_>, chat: i64, text: String) {
        let (bot, work) = (self.bot.clone(), self.shared.kit.work.clone());
        everyone.after(move || work.begin(async move { _ = bot.say(Place { chat, topic: None }, Words::Plain(&text)).await }));
    }

    /// Whether another stranger is answered in this minute.
    fn answers_strangers(&self, everyone: &Everyone<'_>) -> bool {
        self.strangers.take((), everyone.now()).is_ok()
    }
}

/// Sets what a person is told in their chat besides what is said to them.
pub(crate) fn set_asks(everyone: &Everyone<'_>, account: &str, on: bool) -> Result<()> {
    everyone.db().prepare_cached("UPDATE channel_links SET asks = ? WHERE user_id = ? AND channel = 'telegram'")?.execute(rusqlite::params![on, account])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_token_goes_only_to_telegram_or_a_stand_in_here() {
        let url = |named: &'static str| address(&[("TELEGRAM_API_URL".to_owned(), named.to_owned())].into_iter().collect()).map(|url| url.to_string());
        assert_eq!(address(&Env::default()).unwrap().as_str(), "https://api.telegram.org/");
        for named in ["https://api.telegram.org", "http://127.0.0.1:8080", "http://localhost:1/", "http://[::1]:8080"] {
            assert!(url(named).is_ok(), "{named}");
        }
        for named in
            ["http://api.telegram.org", "https://api.telegram.org/x", "https://api.telegram.org.example", "https://127.0.0.1", "http://127.0.0.1:1/x", "http://10.0.0.1", "nothing"]
        {
            assert!(url(named).unwrap_err().0.contains("must be https://api.telegram.org"), "{named}");
        }
    }
}
