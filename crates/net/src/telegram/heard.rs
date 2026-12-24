//! What comes in. Telegram holds a question for updates until there is one, or for almost a minute.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_rules::json;
use tokio::time::{Instant, sleep, sleep_until};

use super::api::{BotFailure, Undone, Updates};
use super::{Bot, number};

/// A hundred updates with Telegram's longest messages fit many times.
const UPDATES_MOST: usize = 8 * 1024 * 1024;
/// How many seconds to wait after one failure, after two, and so on.
const PAUSES: [u32; 5] = [1, 2, 5, 15, 60];

/// What came from Telegram.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Heard {
    /// Who the bot is. This comes first and every ten minutes, since its operator may change it.
    Itself { name: String, topics: bool },
    /// What people did, in its order, and the number from which to listen on. Nothing at all is in it when
    /// all that came is none of the hub's business.
    Updates { updates: Vec<Update>, next: i64 },
}

/// Something that a person did in a private chat with the bot.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Update {
    /// Rises from one to the next.
    pub number: i64,
    pub came: Came,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Came {
    Message(FromPerson),
    Press(Press),
    /// More than the hub takes, and passed over. The chat is known when it was named early enough.
    TooLarge {
        chat: Option<i64>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FromPerson {
    pub chat: i64,
    pub topic: Option<i64>,
    /// When it was written, in seconds since 1970.
    pub written: Option<i64>,
    /// The text, or what stands below a file.
    pub text: String,
    pub file: Option<TheirFile>,
    /// It is neither a text nor a file: a sticker, say, or a place.
    pub something_else: bool,
}

/// A file that a person sent, for [`Bot::fetch`]. It can be kept until then.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TheirFile {
    pub id: String,
    /// What Telegram says of it. Nothing depends on its truth.
    pub size: Option<u64>,
    pub name: Option<String>,
    /// `photo`, `document`, `video`, `audio`, `voice` or `animation`.
    pub kind: String,
}

/// A press on a button under one of the bot's messages. The data is what the person's app sent, which may be
/// one of their own.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Press {
    pub(super) id: String,
    pub(super) message: i64,
    pub chat: i64,
    pub data: String,
}

pub struct Listening {
    bot: Bot,
    /// When the bot said last who it is.
    introduced: Option<Instant>,
    /// How many questions failed in a row, and how the last one did.
    failures: u32,
    last: String,
    /// The last answer was too large, so one update is asked for at a time.
    single: bool,
}

impl Listening {
    pub(super) fn new(bot: Bot) -> Self {
        Self { bot, introduced: None, failures: 0, last: String::new(), single: false }
    }

    /// Waits for what comes next. `from` is the number that the last answer named, kept by the caller together
    /// with what it did about that answer: Telegram forgets what is before it, and gives again what is not.
    /// While Telegram is away or refuses, this waits longer and longer, and the log says so.
    pub async fn next(&mut self, from: i64) -> Heard {
        loop {
            let began = Instant::now();
            match self.ask(from).await {
                Ok(heard) => {
                    if std::mem::take(&mut self.failures) > 0 {
                        self.bot.0.log.info("telegram.polling-again", &[]);
                    }
                    self.last.clear();
                    match heard {
                        Some(heard) => return heard,
                        // Nothing came at once, although Telegram ought to have waited.
                        None => sleep_until(began + self.bot.0.api.net.seconds(1)).await,
                    }
                }
                Err(failure) => sleep(self.pause_after(&failure)).await,
            }
        }
    }

    async fn ask(&mut self, from: i64) -> Result<Option<Heard>, BotFailure> {
        let Bot(bot) = &self.bot;
        if self.introduced.is_none_or(|at| at.elapsed() >= bot.api.net.seconds(600)) {
            let itself = bot.api.call("getMe", &json!({})).await?;
            let name = itself["username"].as_str().filter(|name| (3..=64).contains(&name.len()) && name.bytes().all(is_word)).ok_or_else(|| BotFailure::invalid("getMe"))?;
            self.introduced = Some(Instant::now());
            return Ok(Some(Heard::Itself { name: name.to_owned(), topics: itself["has_topics_enabled"] == true }));
        }
        let wait = Duration::from_secs(bot.api.net.seconds(50).as_secs().max(1));
        let limit = if self.single { 1 } else { 100 };
        let question = json!({ "offset": from, "timeout": wait.as_secs(), "limit": limit, "allowed_updates": ["message", "callback_query"] });
        let (updates, next) = match bot.api.updates(&question, wait, UPDATES_MOST).await? {
            Updates::All(all) => {
                self.single = false;
                read(&all, from, bot.file_most).ok_or_else(|| BotFailure::invalid("getUpdates"))?
            }
            Updates::TooLarge(_) if !self.single => {
                bot.log.warn("telegram.answer-too-large", &[]);
                self.single = true;
                return Box::pin(self.ask(from)).await;
            }
            Updates::TooLarge(beginning) => {
                let update = too_large(&beginning).filter(|update| update.number >= from).ok_or_else(BotFailure::too_large)?;
                bot.log.warn("telegram.update-too-large", &[("update", &update.number)]);
                let next = update.number + 1;
                (vec![update], Some(next))
            }
        };
        Ok(next.map(|next| Heard::Updates { updates, next }))
    }

    fn pause_after(&mut self, failure: &BotFailure) -> Duration {
        let net = &self.bot.0.api.net;
        self.failures += 1;
        let pause = net.seconds(PAUSES[(self.failures as usize).min(PAUSES.len()) - 1]);
        let pause = match (failure.undone, failure.status) {
            (Undone::NotYet { after: Some(after) }, _) => pause.max(after),
            // There is no token, or it is a wrong one.
            _ if failure.is_token() => net.seconds(300),
            // Somebody else listens to the bot.
            (_, Some(409)) => net.seconds(30),
            _ => pause,
        };
        // A failure that lasts is said when it begins, and now and then.
        let what = failure.to_string();
        if what != self.last || self.failures.is_multiple_of(10) {
            self.bot.0.log.warn("telegram.poll-failed", &[("reason", failure), ("in_a_row", &self.failures), ("next_in_s", &pause.as_secs())]);
        }
        self.last = what;
        pause
    }
}

/// What an answer holds from a number on, and the number after it. `None` when it is no list.
fn read(all: &Value, from: i64, file_most: usize) -> Option<(Vec<Update>, Option<i64>)> {
    let mut all: Vec<_> = all.as_array()?.iter().filter_map(|update| Some((update["update_id"].as_i64().filter(|number| *number >= from)?, update))).collect();
    all.sort_by_key(|(number, _)| *number);
    all.dedup_by_key(|(number, _)| *number);
    let next = all.last().map(|(number, _)| number.saturating_add(1));
    let came = |update: &Value| match &update["callback_query"] {
        Value::Null => message(&update["message"], file_most).map(Came::Message),
        query => press(query).map(Came::Press),
    };
    Some((all.into_iter().filter_map(|(number, update)| Some(Update { number, came: came(update)? })).collect(), next))
}

/// The number of a private chat in which a person wrote. The bot answers nobody else, no group and no bot.
fn private_chat(message: &Value) -> Option<i64> {
    let chat = &message["chat"];
    chat["id"].as_i64().filter(|_| chat["type"] == "private" && message["from"]["is_bot"] != true)
}

fn message(message: &Value, file_most: usize) -> Option<FromPerson> {
    let chat = private_chat(message)?;
    let file = file(message, file_most);
    let something_else = !message["text"].is_string() && file.is_none();
    // That a topic was made, renamed or closed is nothing that a person wrote.
    if something_else && message.as_object()?.keys().any(|key| key.starts_with("forum_topic_") || key.starts_with("general_forum_topic_")) {
        return None;
    }
    Some(FromPerson {
        chat,
        topic: number(&message["message_thread_id"]).filter(|_| message["is_topic_message"] == true),
        written: json::whole(&message["date"]),
        text: message["text"].as_str().or(message["caption"].as_str()).unwrap_or_default().to_owned(),
        file,
        something_else,
    })
}

fn file(message: &Value, most: usize) -> Option<TheirFile> {
    let described = |file: &Value, kind: &str| {
        let id = file["file_id"].as_str().filter(|id| (1..=256).contains(&id.len()) && id.bytes().all(|b| is_word(b) || b == b'-'))?;
        Some(TheirFile { id: id.to_owned(), size: file["file_size"].as_u64(), name: file["file_name"].as_str().map(str::to_owned), kind: kind.to_owned() })
    };
    if let Some(sizes) = message["photo"].as_array() {
        // The same photo in several sizes, the largest last.
        let mut sizes: Vec<_> = sizes.iter().filter_map(|size| described(size, "photo")).collect();
        let fits = sizes.iter().rposition(|size| size.size.is_some_and(|size| size <= most as u64));
        return fits.map(|at| sizes.swap_remove(at)).or_else(|| sizes.pop());
    }
    ["document", "video", "audio", "voice", "animation"].iter().find_map(|kind| Some((kind, message.get(kind)?))).and_then(|(kind, file)| described(file, kind))
}

fn press(query: &Value) -> Option<Press> {
    let message = &query["message"];
    let id = query["id"].as_str().filter(|id| (1..=64).contains(&id.len()) && id.bytes().all(|b| is_word(b) || b == b'-'))?;
    // In a private chat the person and the chat have the same number.
    let chat = message["chat"]["id"].as_i64().filter(|chat| message["chat"]["type"] == "private" && query["from"]["is_bot"] != true && query["from"]["id"] == *chat)?;
    Some(Press { id: id.to_owned(), message: number(&message["message_id"])?, chat, data: query["data"].as_str().unwrap_or_default().to_owned() })
}

/// The first update of an answer of which only the beginning is there.
fn too_large(beginning: &[u8]) -> Option<Update> {
    let answer = json::parse(&closed(&String::from_utf8_lossy(beginning))).ok()?;
    let update = &answer["result"][0];
    Some(Update { number: update["update_id"].as_i64()?, came: Came::TooLarge { chat: private_chat(&update["message"]) } })
}

/// The beginning of a JSON text as far as it is complete, with an end.
fn closed(beginning: &str) -> String {
    let complete = &beginning[..open_at_end(beginning).1];
    let ends = open_at_end(complete).0;
    complete.chars().chain(ends.into_iter().rev()).collect()
}

/// The ends of what is still open at the end of the beginning of a JSON text, and where its last comma is.
fn open_at_end(text: &str) -> (Vec<char>, usize) {
    let (mut ends, mut comma) = (Vec::new(), 0);
    let (mut in_text, mut escaped) = (false, false);
    for (at, c) in text.char_indices() {
        match c {
            _ if escaped => escaped = false,
            '\\' if in_text => escaped = true,
            '"' => in_text = !in_text,
            _ if in_text => {}
            '{' => ends.push('}'),
            '[' => ends.push(']'),
            '}' | ']' => _ = ends.pop(),
            ',' => comma = at,
            _ => {}
        }
    }
    (ends, comma)
}

fn is_word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

#[cfg(test)]
mod tests {
    use super::*;

    const PRIVATE: &str = r#"{"id":7,"first_name":"Ann","type":"private"}"#;

    fn heard(updates: &str) -> (Vec<Update>, Option<i64>) {
        read(&json::parse(&format!("[{updates}]")).unwrap(), 10, 1000).unwrap()
    }

    fn one(update: &str) -> Option<Came> {
        heard(&format!(r#"{{"update_id":10,{update}}}"#)).0.pop().map(|update| update.came)
    }

    fn written(fields: &str) -> Option<FromPerson> {
        let Came::Message(message) = one(&format!(r#""message":{{"message_id":1,"date":1700000000,"from":{{"id":7,"is_bot":false}},"chat":{PRIVATE},{fields}}}"#))? else {
            return None;
        };
        Some(message)
    }

    #[test]
    fn updates_come_once_and_in_their_order() {
        let update = |number: i64| format!(r#"{{"update_id":{number},"message":{{"chat":{PRIVATE},"text":"{number}"}}}}"#);
        let (updates, next) = heard(&[update(12), update(11), update(9), update(12), "{}".into(), "3".into()].join(","));
        assert_eq!(updates.iter().map(|update| update.number).collect::<Vec<_>>(), [11, 12]);
        assert_eq!(next, Some(13));
        // What is nobody's message is passed over too.
        assert_eq!(heard(r#"{"update_id":20,"poll":{}}"#), (vec![], Some(21)));
        assert_eq!(heard(""), (vec![], None));
        assert_eq!(read(&json!({}), 0, 0), None);
    }

    #[test]
    fn only_people_in_private_chats_are_heard() {
        let group = r#""message":{"from":{"id":7},"chat":{"id":-5,"type":"group"},"text":"hello"}"#;
        let bot = format!(r#""message":{{"from":{{"id":7,"is_bot":true}},"chat":{PRIVATE},"text":"hello"}}"#);
        assert_eq!((one(group), one(&bot), one(r#""message":5"#), one(r#""message":{"chat":{"id":"7","type":"private"}}"#)), (None, None, None, None));
        let message = written(r#""text":"hello""#).unwrap();
        assert_eq!(message, FromPerson { chat: 7, topic: None, written: Some(1_700_000_000), text: "hello".into(), file: None, something_else: false });
    }

    #[test]
    fn a_topic_is_one_only_where_telegram_says_so() {
        assert_eq!(written(r#""text":"a","message_thread_id":5,"is_topic_message":true"#).unwrap().topic, Some(5));
        assert_eq!(written(r#""text":"a","message_thread_id":5"#).unwrap().topic, None);
        assert_eq!(written(r#""forum_topic_created":{"name":"x"}"#), None);
        assert!(written(r#""sticker":{"file_id":"abc"}"#).unwrap().something_else);
    }

    #[test]
    fn a_file_is_taken_with_what_stands_below_it() {
        let message = written(r#""caption":"see","document":{"file_id":"AB-c_1","file_size":5,"file_name":"cut \ud83d.pdf"}"#).unwrap();
        assert_eq!((&message.text[..], message.something_else), ("see", false));
        assert_eq!(message.file.unwrap(), TheirFile { id: "AB-c_1".into(), size: Some(5), name: Some("cut \u{fffd}.pdf".into()), kind: "document".into() });
        assert_eq!(written(r#""document":{"file_id":"../secret"}"#).unwrap().file, None);
        let photo = |sizes: &str| written(&format!(r#""photo":[{sizes}]"#)).unwrap().file.unwrap().id;
        let [small, middle, large] = [r#"{"file_id":"small","file_size":10}"#, r#"{"file_id":"middle","file_size":1000}"#, r#"{"file_id":"large","file_size":1001}"#];
        assert_eq!(photo(&format!("{small},{middle},{large}")), "middle");
        assert_eq!(photo(large), "large");
    }

    #[test]
    fn a_press_counts_only_from_the_person_of_the_chat() {
        let press = |from: &str, chat: &str| one(&format!(r#""callback_query":{{"id":"55","from":{from},"data":"ask:x:1","message":{{"message_id":3,"chat":{chat}}}}}"#));
        assert_eq!(press(r#"{"id":7}"#, PRIVATE), Some(Came::Press(Press { id: "55".into(), message: 3, chat: 7, data: "ask:x:1".into() })));
        assert_eq!(press(r#"{"id":8}"#, PRIVATE), None);
        assert_eq!(press(r#"{"id":7,"is_bot":true}"#, PRIVATE), None);
        assert_eq!(press(r#"{"id":-7}"#, r#"{"id":-7,"type":"group"}"#), None);
    }

    #[test]
    fn an_update_is_known_from_its_beginning() {
        let answer = |chat: &str| {
            format!(r#"{{"ok":true,"result":[{{"update_id":41,"message":{{"message_id":1,"from":{{"id":7,"first_name":"A \"b\", c"}},"chat":{chat},"date":1,"text":"aaaa"#)
        };
        let passed = |beginning: &str| too_large(beginning.as_bytes()).map(|update| (update.number, update.came));
        assert_eq!(passed(&answer(r#"{"id":7,"first_name":"Ann {[","type":"private"}"#)), Some((41, Came::TooLarge { chat: Some(7) })));
        assert_eq!(passed(&answer(r#"{"type":"private","id":7}"#)), Some((41, Came::TooLarge { chat: Some(7) })));
        assert_eq!(passed(&answer(r#"{"id":-7,"type":"group"}"#)), Some((41, Came::TooLarge { chat: None })));
        // The end came before the chat, or in the middle of it.
        assert_eq!(passed(r#"{"ok":true,"result":[{"update_id":41,"message":{"text":"aaaa"#), Some((41, Came::TooLarge { chat: None })));
        assert_eq!(passed(r#"{"ok":true,"result":[{"update_id":41,"message":{"chat":{"id":7,"first_name":"Ann"#), Some((41, Came::TooLarge { chat: None })));
        for nothing in ["", "<html>", r#"{"ok":true,"result":[{"update_id":4"#, r#"{"ok":true,"result":["aaaa"#, &"[,".repeat(1000)] {
            assert_eq!(passed(nothing), None, "{nothing}");
        }
    }
}
