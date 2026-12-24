use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::sync::watch;
use tokio::time::{sleep, timeout};

use crate::{Asked, Reply, Web};

/// The name of the bot.
pub const BOT_NAME: &str = "tilee_test_bot";

/// One way in which Telegram fails.
#[derive(Clone, Debug)]
pub enum Trouble {
    /// Never answers.
    Silence,
    /// Answers with what is no JSON.
    Garbage,
    /// Answers with this many bytes.
    Huge(usize),
    /// Says no, in the words of its API.
    Refuse { status: u16, words: &'static str, retry_after: Option<u32> },
}

/// What the bot said in a chat, as it stands there now.
#[derive(Clone, Debug)]
pub struct Said {
    pub chat: i64,
    pub topic: Option<i64>,
    pub number: i64,
    pub text: String,
    /// The labels of the buttons below it with what each brings, row by row.
    pub buttons: Vec<Vec<(String, String)>>,
    /// The whole request.
    pub request: Value,
}

/// A file that the bot gave.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Given {
    pub method: String,
    pub chat: i64,
    pub topic: Option<i64>,
    pub name: String,
    pub kind: String,
    pub bytes: Vec<u8>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Topic {
    pub chat: i64,
    pub name: String,
    pub deleted: bool,
}

#[derive(Default)]
struct State {
    updates: Vec<Value>,
    /// What the hub asked, in order: the method and its parameters.
    asked: Vec<(String, Value)>,
    said: Vec<Said>,
    given: Vec<Given>,
    topics: HashMap<i64, Topic>,
    has_topics: bool,
    files: HashMap<String, (Vec<u8>, usize)>,
    troubles: VecDeque<(&'static str, Trouble)>,
    /// The last number given to an update, a message or a topic.
    last: i64,
}

impl State {
    fn number(&mut self) -> i64 {
        self.last += 1;
        self.last
    }
}

/// Telegram's Bot API for one bot. It holds a question for updates until one comes, keeps what the bot says
/// and gives, has topics in private chats, and fails as it is told. It refuses what Telegram refuses.
pub struct TelegramStandIn {
    web: Web,
    shared: Arc<Shared>,
    token: String,
}

struct Shared {
    state: Mutex<State>,
    /// Rises with everything that happens.
    happened: watch::Sender<u64>,
}

impl Shared {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn change<T>(&self, change: impl FnOnce(&mut State) -> T) -> T {
        let changed = change(&mut self.state());
        self.happened.send_modify(|count| *count += 1);
        changed
    }
}

impl TelegramStandIn {
    pub async fn start() -> Self {
        // Put together here, so that nobody who looks for secrets takes this file for one.
        let token = format!("123456789:{}", "stand-in_".repeat(4));
        let shared = Arc::new(Shared { state: Mutex::new(State { last: 1000, ..State::default() }), happened: watch::Sender::new(0) });
        let (known, telegram) = (token.clone(), shared.clone());
        let web = Web::start(None, move |asked| {
            let (known, telegram) = (known.clone(), telegram.clone());
            async move { telegram.answer(&known, asked).await }
        })
        .await;
        Self { web, shared, token }
    }

    pub fn url(&self) -> String {
        format!("http://{}", self.web.address)
    }

    /// What has to be in the file of the bot's token.
    pub fn token(&self) -> &str {
        &self.token
    }

    /// The next request of a method fails like this; `*` is any method. Several come one after another.
    pub fn fail(&self, method: &'static str, trouble: Trouble) {
        self.shared.state().troubles.push_back((method, trouble));
    }

    /// Whether the bot has topics.
    pub fn with_topics(&self, has: bool) {
        self.shared.state().has_topics = has;
    }

    /// A person writes in their chat with the bot. The number of the update.
    pub fn write(&self, chat: i64, text: &str) -> i64 {
        self.message(chat, json!({ "text": text }))
    }

    /// A person sends something, with the fields that say what.
    pub fn message(&self, chat: i64, fields: Value) -> i64 {
        let person = json!({ "id": chat, "is_bot": false, "first_name": "Ann" });
        self.shared.change(|state| {
            let mut message = json!({ "message_id": state.number(), "from": person, "chat": { "id": chat, "first_name": "Ann", "type": "private" }, "date": 1_800_000_000 });
            message.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
            update(state, json!({ "message": message }))
        })
    }

    /// A person presses the button of a message that has this label. What the hub answers on their screen comes
    /// with [`TelegramStandIn::on_screen`] for the number that this gives.
    pub fn press(&self, said: &Said, label: &str) -> i64 {
        let (_, data) = said.buttons.iter().flatten().find(|(text, _)| text == label).unwrap_or_else(|| panic!("no button {label:?} in {:?}", said.buttons));
        let person = json!({ "id": said.chat, "is_bot": false, "first_name": "Ann" });
        let message = json!({ "message_id": said.number, "date": 0, "chat": { "id": said.chat, "type": "private" } });
        self.shared.change(|state| {
            let query = state.number();
            update(state, json!({ "callback_query": { "id": query.to_string(), "from": person, "message": message, "chat_instance": "1", "data": data } }));
            query
        })
    }

    /// An update of any form.
    pub fn update(&self, fields: Value) -> i64 {
        self.shared.change(|state| update(state, fields))
    }

    /// A file that a person sent under this id. Telegram says it has `declared` bytes.
    pub fn file(&self, id: &str, bytes: &[u8], declared: usize) {
        self.shared.state().files.insert(id.to_owned(), (bytes.to_vec(), declared));
    }

    /// What the bot said in a chat.
    pub fn said_to(&self, chat: i64) -> Vec<Said> {
        self.shared.state().said.iter().filter(|said| said.chat == chat).cloned().collect()
    }

    pub fn given_to(&self, chat: i64) -> Vec<Given> {
        self.shared.state().given.iter().filter(|given| given.chat == chat).cloned().collect()
    }

    /// A person deletes a topic of theirs.
    pub fn delete_topic(&self, number: i64) {
        self.shared.change(|state| state.topics.get_mut(&number).expect("there is such a topic").deleted = true);
    }

    pub fn topic(&self, number: i64) -> Option<Topic> {
        self.shared.state().topics.get(&number).cloned()
    }

    /// The parameters of every request of a method.
    pub fn asked(&self, method: &str) -> Vec<Value> {
        self.shared.state().asked.iter().filter(|(asked, _)| asked == method).map(|(_, parameters)| parameters.clone()).collect()
    }

    /// What the hub showed on the screen after a press, once it did.
    pub async fn on_screen(&self, press: i64) -> String {
        let id = press.to_string();
        let answer = self.once(|telegram| telegram.asked("answerCallbackQuery").into_iter().find(|answer| answer["callback_query_id"] == id)).await;
        answer["text"].as_str().unwrap_or_default().to_owned()
    }

    /// Waits until there is something. A test that waits in vain ends by its own time limit.
    pub async fn once<T>(&self, find: impl Fn(&Self) -> Option<T>) -> T {
        let mut happened = self.shared.happened.subscribe();
        loop {
            if let Some(found) = find(self) {
                return found;
            }
            happened.changed().await.expect("the stand-in serves as long as it is there");
        }
    }
}

fn update(state: &mut State, fields: Value) -> i64 {
    let number = state.number();
    // The number comes first, as Telegram writes it.
    let mut update = json!({ "update_id": number });
    update.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
    state.updates.push(update);
    number
}

/// Telegram's no: its status and its words.
type No = (u16, &'static str);

const NO_THREAD: No = (400, "Bad Request: message thread not found");

impl Shared {
    async fn answer(&self, token: &str, asked: Asked) -> Reply {
        if let Some(path) = asked.path.strip_prefix(&format!("/file/bot{token}/")) {
            return self.state().files.get(path).map_or_else(|| Reply::status(404), |(bytes, _)| Reply::ok(bytes.clone()));
        }
        let Some(method) = asked.path.strip_prefix(&format!("/bot{token}/")).map(str::to_owned) else { return no((401, "Unauthorized"), None) };
        let (parameters, file) = parameters(&asked);
        let trouble = self.change(|state| {
            state.asked.push((method.clone(), parameters.clone()));
            let at = state.troubles.iter().position(|(of, _)| *of == method || *of == "*")?;
            state.troubles.remove(at).map(|(_, trouble)| trouble)
        });
        match trouble {
            Some(Trouble::Silence) => return Reply::Silence,
            Some(Trouble::Garbage) => return Reply::ok("<html>not json"),
            Some(Trouble::Huge(size)) => return Reply::ok(vec![b' '; size]),
            Some(Trouble::Refuse { status, words, retry_after }) => return no((status, words), retry_after),
            None => {}
        }
        if method == "getUpdates" {
            return yes(self.updates(&parameters).await);
        }
        self.change(|state| done(state, &method, &parameters, file)).map_or_else(|refusal| no(refusal, None), yes)
    }

    async fn updates(&self, question: &Value) -> Value {
        let from = question["offset"].as_i64().unwrap();
        let mut happened = self.happened.subscribe();
        self.state().updates.retain(|update| update["update_id"].as_i64().unwrap() >= from);
        let found = async {
            while self.state().updates.is_empty() {
                happened.changed().await.expect("this is what makes things happen");
            }
        };
        timeout(Duration::from_secs(question["timeout"].as_u64().unwrap()), found).await.ok();
        // Updates that come at the same time come together.
        sleep(Duration::from_millis(1)).await;
        self.state().updates.iter().take(question["limit"].as_u64().unwrap() as usize).cloned().collect()
    }
}

fn yes(result: Value) -> Reply {
    Reply::ok(json!({ "ok": true, "result": result }).to_string())
}

fn no((status, words): No, retry_after: Option<u32>) -> Reply {
    let mut said = json!({ "ok": false, "error_code": status, "description": words });
    if let Some(seconds) = retry_after {
        said["parameters"] = json!({ "retry_after": seconds });
    }
    Reply::Answer { status, headers: Vec::new(), body: said.to_string().into() }
}

fn done(state: &mut State, method: &str, asked: &Value, file: Option<Given>) -> Result<Value, No> {
    let chat = asked["chat_id"].as_i64().unwrap_or_default();
    let topic = asked["message_thread_id"].as_i64();
    if topic.is_some_and(|topic| !state.has_topics || state.topics.get(&topic).is_none_or(|topic| topic.deleted || topic.chat != chat)) {
        return Err(NO_THREAD);
    }
    match method {
        "getMe" => Ok(json!({ "id": 123_456_789, "is_bot": true, "first_name": "Tilee", "username": BOT_NAME, "has_topics_enabled": state.has_topics })),
        "sendMessage" => {
            let text =
                asked["text"].as_str().filter(|text| !text.is_empty() && text.encode_utf16().count() <= 4096).ok_or((400, "Bad Request: message text is empty or too long"))?;
            let number = state.number();
            state.said.push(Said { chat, topic, number, text: text.to_owned(), buttons: buttons(asked)?, request: asked.clone() });
            Ok(json!({ "message_id": number }))
        }
        "editMessageText" => {
            let buttons = buttons(asked)?;
            let said = state.said.iter_mut().find(|said| said.chat == chat && said.number == asked["message_id"]).ok_or((400, "Bad Request: message to edit not found"))?;
            if said.text == asked["text"] && said.buttons == buttons {
                return Err((400, "Bad Request: message is not modified: specified new message content and reply markup are exactly the same"));
            }
            said.text = asked["text"].as_str().ok_or((400, "Bad Request: message text is empty"))?.to_owned();
            said.buttons = buttons;
            Ok(true.into())
        }
        "answerCallbackQuery" => Ok(true.into()),
        "sendPhoto" | "sendDocument" => {
            let field = method.trim_start_matches("send").to_ascii_lowercase();
            let file = file.filter(|file| file.method == field).ok_or((400, "Bad Request: there is no file in the request"))?;
            state.given.push(Given { method: method.to_owned(), chat, topic, ..file });
            Ok(json!({ "message_id": state.number() }))
        }
        "createForumTopic" if !state.has_topics => Err((400, "Bad Request: the chat is not a forum")),
        "createForumTopic" => {
            let (name, number) = (topic_name(asked)?, state.number());
            state.topics.insert(number, Topic { chat, name, deleted: false });
            Ok(json!({ "message_thread_id": number }))
        }
        "editForumTopic" => {
            state.topics.get_mut(&topic.unwrap_or_default()).ok_or(NO_THREAD)?.name = topic_name(asked)?;
            Ok(true.into())
        }
        "deleteForumTopic" => {
            state.topics.get_mut(&topic.unwrap_or_default()).ok_or(NO_THREAD)?.deleted = true;
            Ok(true.into())
        }
        "getFile" => {
            let id = asked["file_id"].as_str().unwrap_or_default();
            let (_, declared) = state.files.get(id).ok_or((400, "Bad Request: invalid file_id"))?;
            Ok(json!({ "file_id": id, "file_size": declared, "file_path": id }))
        }
        _ => Err((404, "Not Found: method not found")),
    }
}

fn topic_name(asked: &Value) -> Result<String, No> {
    asked["name"].as_str().filter(|name| (1..=128).contains(&name.chars().count())).map(str::to_owned).ok_or((400, "Bad Request: TOPIC_NAME_INVALID"))
}

fn buttons(asked: &Value) -> Result<Vec<Vec<(String, String)>>, No> {
    let rows = asked["reply_markup"]["inline_keyboard"].as_array().map(Vec::as_slice).unwrap_or_default();
    let button = |button: &Value| {
        let (label, data) = (button["text"].as_str()?, button["callback_data"].as_str()?);
        (!label.is_empty() && (1..=64).contains(&data.len())).then(|| (label.to_owned(), data.to_owned()))
    };
    let rows = rows.iter().map(|row| row.as_array()?.iter().map(button).collect()).collect::<Option<_>>();
    rows.ok_or((400, "Bad Request: BUTTON_DATA_INVALID"))
}

/// What a request carries, as JSON or as an upload.
fn parameters(asked: &Asked) -> (Value, Option<Given>) {
    let Some(mark) = asked.header("content-type").and_then(|kind| kind.strip_prefix("multipart/form-data; boundary=")) else {
        return (serde_json::from_slice(&asked.body).unwrap(), None);
    };
    let (mut parameters, mut file) = (json!({}), None);
    // Every byte is a character of its own here, so that a file's bytes stay what they are.
    let body: String = asked.body.iter().map(|b| char::from(*b)).collect();
    let bytes = |text: &str| text.chars().map(|c| c as u8).collect::<Vec<_>>();
    let body = body.strip_suffix(&format!("\r\n--{mark}--\r\n")).unwrap();
    for part in format!("\r\n{body}").split(&format!("\r\n--{mark}\r\n")).skip(1) {
        let (head, content) = part.split_once("\r\n\r\n").unwrap();
        let head = String::from_utf8(bytes(head)).unwrap();
        let named = |what: &str| Some(head.split_once(&format!("{what}=\""))?.1.split_once('"')?.0.to_owned());
        let field = named(" name").unwrap();
        match named("filename") {
            None => parameters[field] = content.parse::<i64>().unwrap().into(),
            Some(name) => {
                let kind = head.split_once("Content-Type: ").unwrap().1.to_owned();
                file = Some(Given { method: field, chat: 0, topic: None, name, kind, bytes: bytes(content) });
            }
        }
    }
    (parameters, file)
}
