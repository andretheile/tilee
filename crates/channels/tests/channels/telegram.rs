//! People, their chats with the bot, and their assistants.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use tilee_channels::{Channel, Message, TileChat, TileLine, To, WhyNot};
use tilee_kit::{Answer, Refusal};
use tilee_stand_ins::{Device, Said, Trouble};

use crate::chat_of;
use crate::hub::{Hub, MINUTE, NOW, World};

/// The chats of Anna, of Bo, and of somebody whom nobody knows.
pub const ANNA: i64 = 4001;
pub const BO: i64 = 4002;
const NOBODY: i64 = 4003;
pub const CHAT: To<'static> = To::These(&[Channel::Telegram]);

/// Somebody who takes what people say to their assistants.
#[derive(Default)]
struct Assistant {
    heard: Mutex<Vec<String>>,
    answers: Mutex<VecDeque<Answer<Option<String>>>>,
    /// Their workspaces do not run.
    is_away: AtomicBool,
}

impl Assistant {
    fn of(hub: &Hub) -> Arc<Self> {
        let this = Arc::new(Self::default());
        let hears = Arc::clone(&this);
        hub.channels.hears(move |said| {
            let this = Arc::clone(&hears);
            async move {
                let tile = said.tile.map(|tile| format!(" about {tile}")).unwrap_or_default();
                let file = match said.file {
                    Some(file) => {
                        let file = file.fetch().await?;
                        format!(" with {} ({}, {} bytes)", file.name, file.kind, file.bytes.len())
                    }
                    None => String::new(),
                };
                this.heard.lock().unwrap().push(format!("{}{tile}: {}{file}", said.account, said.text));
                if this.is_away.load(Ordering::Relaxed) {
                    return Err(Refusal::workspace_offline());
                }
                this.answers.lock().unwrap().pop_front().unwrap_or(Ok(None))
            }
        });
        this
    }

    fn heard(&self) -> Vec<String> {
        std::mem::take(&mut *self.heard.lock().unwrap())
    }

    fn answers(&self, next: Answer<Option<&str>>) {
        self.answers.lock().unwrap().push_back(next.map(|answer| answer.map(str::to_owned)));
    }

    fn goes_away(&self) {
        self.is_away.store(true, Ordering::Relaxed);
    }
}

fn labels(said: &Said) -> Vec<&str> {
    said.buttons.iter().flatten().map(|(label, _)| &label[..]).collect()
}

impl World {
    /// What the bot says in a chat from here on, once there are so many texts in it.
    async fn says(&self, hub: &Hub, chat: i64, all: usize) -> Vec<String> {
        let said = self.telegram.once(|telegram| Some(telegram.said_to(chat)).filter(|said| said.len() >= all)).await;
        hub.kit.work.settled().await;
        assert_eq!(self.telegram.said_to(chat).len(), all);
        said.into_iter().map(|said| said.text).collect()
    }

    /// Writes in a chat, and gives what the bot says next there.
    async fn write(&self, hub: &Hub, chat: i64, text: &str) -> String {
        let before = self.telegram.said_to(chat).len();
        self.telegram.write(chat, text);
        self.says(hub, chat, before + 1).await.pop().unwrap()
    }

    /// Writes something that the bot says nothing about.
    async fn write_only(&self, hub: &Hub, chat: i64, text: &str) {
        let before = self.telegram.said_to(chat).len();
        let update = self.telegram.write(chat, text);
        self.taken(hub, update).await;
        assert_eq!(self.telegram.said_to(chat).len(), before, "{:?}", self.telegram.said_to(chat).pop());
    }

    /// Waits until the hub took an update.
    pub async fn taken(&self, hub: &Hub, update: i64) {
        self.telegram.once(|telegram| telegram.asked("getUpdates").last().filter(|asked| asked["offset"].as_i64() > Some(update)).map(|_| ())).await;
        hub.kit.work.settled().await;
    }

    /// Presses a button of what the bot said last in a chat. What came on the screen, and what the message says now.
    pub async fn presses(&self, hub: &Hub, chat: i64, label: &str) -> (String, Said) {
        let said = self.telegram.said_to(chat).pop().unwrap();
        let on_screen = self.telegram.on_screen(self.telegram.press(&said, label)).await;
        hub.kit.work.settled().await;
        (on_screen, self.telegram.said_to(chat).into_iter().find(|now| now.number == said.number).unwrap())
    }

    pub async fn pair(&self, hub: &Hub, who: &str, chat: i64) -> String {
        let code = hub.code(who).await;
        self.write(hub, chat, &code).await
    }
}

impl Hub {
    async fn code(&self, who: &str) -> String {
        let (status, shown) = self.asks(who, "POST", "/api/channels/telegram/pairing", Value::Null).await;
        assert_eq!(status, 201, "{shown}");
        shown["code"].as_str().unwrap().to_owned()
    }

    async fn telegram_of(&self, who: &str) -> Value {
        self.asks(who, "GET", "/api/channels", Value::Null).await.1["telegram"].take()
    }

    pub async fn has(&self, who: &str, chat: TileChat) {
        self.kit.change(who, move |own| Ok(own.put(&chat)?)).await.unwrap();
        self.kit.work.round("telegram-topics").await;
        self.kit.work.settled().await;
    }

    pub async fn chat_about(&self, who: &str, tile: &'static str) -> TileChat {
        self.kit.look(who, move |own| Ok(own.get(tile)?)).await.unwrap().unwrap()
    }

    /// Has the buttons below questions count, as they do once an area has the questions of people.
    pub fn takes_presses(&self) {
        self.channels.asks(|_, _| std::future::ready(Ok(None)), |_| std::future::ready(Ok(None)));
    }
}

#[tokio::test]
async fn a_code_from_settings_pairs_a_chat() {
    let (world, hub) = World::with_bot().await;
    let telegram = &world.telegram;
    telegram.once(|telegram| telegram.asked("getUpdates").pop()).await;
    let off = json!({
        "bot": "tilee_test_bot", "paired": false, "since": null, "assistant": false, "asks": true, "pairingUntil": null, "sentToday": 0, "topics": false,
    });
    assert_eq!(hub.telegram_of("anna").await, off);
    let set = async |body: Value| hub.asks("anna", "PATCH", "/api/channels/telegram", body).await;
    assert_eq!(set(json!({ "assistant": true })).await, (409, json!("not_paired")));

    let (status, shown) = hub.asks("anna", "POST", "/api/channels/telegram/pairing", Value::Null).await;
    let code = shown["code"].as_str().unwrap();
    assert_eq!((status, code.len(), &shown["bot"], &shown["expiresAt"]), (201, 14, &json!("tilee_test_bot"), &json!("2026-12-24T08:10:00.000Z")));
    assert_eq!(shown["link"], format!("https://t.me/tilee_test_bot?start={}", code.replace('-', "")));
    assert_eq!(hub.telegram_of("anna").await["pairingUntil"], "2026-12-24T08:10:00.000Z");
    let stranger = "Tilee: this bot answers only people who paired it with their account, in Settings, Notifications.\n\
                    Tilee: Dieser Bot antwortet nur Menschen, die ihn unter Einstellungen, Mitteilungen, mit ihrem Konto verbunden haben.";
    assert_eq!(world.write(&hub, NOBODY, "Hello?").await, stranger);
    assert_eq!(world.write(&hub, NOBODY, "ABCD-EFGH-2345").await, stranger);

    let paired = world.write(&hub, ANNA, &format!("/start {}", code.replace('-', "").to_lowercase())).await;
    assert!(paired.starts_with("Dieser Chat ist jetzt mit @anna auf Tilee verbunden."), "{paired}");
    let state = hub.telegram_of("anna").await;
    assert_eq!([&state["paired"], &state["since"], &state["pairingUntil"], &state["sentToday"]], [&json!(true), &json!("2026-12-24T08:00:00.000Z"), &Value::Null, &json!(1)]);
    // It is good once.
    assert_eq!(world.write(&hub, NOBODY, code).await, stranger);
    let (_, state) = set(json!({ "assistant": true, "asks": false })).await;
    assert_eq!([&state["telegram"]["assistant"], &state["telegram"]["asks"]], [true, false]);

    // A chat that has an account keeps it, and the code of another one stays good for that.
    let bos = hub.code("bo").await;
    let occupied = world.write(&hub, ANNA, &bos).await;
    assert!(occupied.starts_with("Dieser Chat ist mit @anna auf Tilee verbunden, deshalb wurde der Code nicht verwendet."), "{occupied}");
    assert!(world.write(&hub, BO, &bos).await.starts_with("This chat is now paired with @bo on Tilee."));

    // Another chat of hers takes the place of the first, and has what she switched on.
    assert_eq!(hub.news(), Vec::<String>::new());
    world.pair(&hub, "anna", NOBODY).await;
    assert_eq!(
        hub.news(),
        [
            "anna: Another Telegram chat is paired with your board now, in place of the one before. The one before gets nothing from your board any more, and what is written there no longer reaches your assistant."
        ]
    );
    assert_eq!(hub.telegram_of("anna").await["assistant"], true);
    assert_eq!(world.write(&hub, ANNA, "Hello?").await, stranger);

    // After ten minutes nobody can use it.
    let late = hub.code("bo").await;
    hub.kit.clock.move_by(10 * MINUTE);
    assert_eq!(world.write(&hub, ANNA, &late).await, stranger);
    let log = hub.log().join("\n");
    assert!(!log.contains(code) && !log.contains(&ANNA.to_string()) && log.contains("telegram.paired account=@anna in_place_of_another=true"), "{log}");
}

#[tokio::test]
async fn a_pairing_ends_from_either_side() {
    let (world, hub) = World::with_bot().await;
    world.pair(&hub, "anna", ANNA).await;
    world.pair(&hub, "bo", BO).await;
    let phone = Device::new("phone");
    hub.allows("bo", &phone).await;
    let open = hub.code("anna").await;
    let gone = world.write(&hub, ANNA, "/Unpair@tilee_test_bot").await;
    assert!(gone.starts_with("Dieser Chat ist nicht mehr mit @anna auf Tilee verbunden"), "{gone}");
    assert_eq!(
        hub.news(),
        [
            "anna: The Telegram chat paired with your board unpaired itself with /unpair: it gets nothing from your board any more, and what is written there no longer reaches your assistant.",
            "anna has no phone"
        ]
    );
    // The code that she has open is still good.
    assert!(world.write(&hub, ANNA, &open).await.contains("jetzt mit @anna"));

    hub.code("anna").await;
    let (_, state) = hub.asks("anna", "DELETE", "/api/channels/telegram", Value::Null).await;
    assert_eq!([&state["telegram"]["paired"], &state["telegram"]["pairingUntil"]], [&json!(false), &Value::Null]);
    assert_eq!(
        hub.news(),
        ["anna: Telegram was unpaired: the chat gets nothing from your board any more, and what is written there no longer reaches your assistant.", "anna has no phone"]
    );
    hub.asks("anna", "DELETE", "/api/channels/telegram", Value::Null).await;
    assert_eq!(hub.news(), Vec::<String>::new());
    assert_eq!(hub.tell("anna", CHAT, Message::new("Hi")).await.unwrap()[0].why_not, Some(WhyNot::NotAvailable));

    // Bo has another way to his phone. A suspended account hears nothing, and can still leave.
    hub.sql("UPDATE users SET suspended_at = '2026-01-01T00:00:00.000Z' WHERE id = 'bo'".into()).await;
    world.write_only(&hub, BO, "Hello?").await;
    assert!(world.write(&hub, BO, "/unpair").await.starts_with("This chat is no longer paired with @bo"));
    assert_eq!(
        hub.news(),
        [
            "bo: The Telegram chat paired with your board unpaired itself with /unpair: it gets nothing from your board any more, and what is written there no longer reaches your assistant."
        ]
    );
}

#[tokio::test]
async fn nobody_finds_a_code_by_trying() {
    let (world, hub) = World::with_bot().await;
    world.pair(&hub, "anna", ANNA).await;
    let assistant = Assistant::of(&hub);
    for _ in 0..5 {
        world.write_only(&hub, ANNA, "ABCD-EFGH-2345").await;
    }
    assert_eq!(assistant.heard().len(), 5, "what is no code goes on as a message");
    // Now also the right one is not looked at.
    let code = hub.code("anna").await;
    assert!(world.write(&hub, ANNA, &code).await.starts_with("Das sieht aus wie ein Code, aber dieser Chat hat in den letzten 10 Minuten zu viele Codes geschickt"));
    // Strangers are answered thirty times a minute, all together.
    for _ in 0..30 {
        world.write(&hub, NOBODY, "Hi").await;
    }
    world.write_only(&hub, NOBODY, "Hi").await;
    hub.kit.clock.move_by(MINUTE);
    world.write(&hub, NOBODY, "Hi").await;
}

#[tokio::test]
async fn what_a_person_writes_goes_to_their_assistant() {
    let (world, hub) = World::with_bot().await;
    world.pair(&hub, "bo", BO).await;
    world.write_only(&hub, BO, " Water the *ferns* \n").await;
    let assistant = Assistant::of(&hub);
    hub.kit.work.settled().await;
    assert_eq!(assistant.heard(), ["bo: Water the *ferns*"]);
    // What the hub does itself is answered at once.
    assistant.answers(Ok(Some("Started **anew**.")));
    assert_eq!(world.write(&hub, BO, "/new").await, "Started anew.");
    assert_eq!(assistant.heard(), ["bo: /new"]);

    // What is not for the assistant.
    assert!(world.write(&hub, BO, "/start").await.starts_with("This chat is paired with @bo on Tilee. Write to your assistant here."));
    assert_eq!(world.write(&hub, BO, "/Model@tilee_test_bot opus").await, "/model changes a setting, and settings are changed on the board only.");
    assert_eq!(world.write(&hub, BO, &"ä".repeat(8001)).await, "Not passed on: a message may have at most 8000 characters.");
    let said = |fields: Value| {
        let before = world.telegram.said_to(BO).len();
        world.telegram.message(BO, fields);
        world.says(&hub, BO, before + 1)
    };
    assert_eq!(said(json!({ "sticker": {} })).await.pop().unwrap(), "Only text, pictures and files reach your assistant from here.");
    let late = (NOW.0 - 16 * MINUTE) / 1000;
    let answer = said(json!({ "text": "Buy milk", "date": late })).await.pop().unwrap();
    assert_eq!(answer, "Not passed on: your message from 07:44 UTC reached Tilee only now, too late to act on. Send it again if it still matters.");
    assert_eq!(assistant.heard(), Vec::<String>::new());

    // Why it was not taken, in words.
    for (code, why) in [
        ("not_signed_in", "Not passed on to your assistant: your AI has to be signed in again, on the board."),
        ("message_too_long", "Not passed on: a message may have at most 8000 characters."),
        ("something_new", "Not passed on to your assistant: it could not be passed on now. Try again later, or write on the board."),
    ] {
        assistant.answers(Err(Refusal::conflict(code, "no")));
        assert_eq!(world.write(&hub, BO, "Hi").await, why);
    }
    hub.log();
    // One that cannot be read holds up nobody.
    hub.sql("INSERT INTO telegram_inbox VALUES (1, 'bo', '4002', '{', 0)".into()).await;
    let before = world.telegram.said_to(BO).len();
    hub.kit.work.round("telegram-inbox").await;
    assert!(world.says(&hub, BO, before + 1).await.pop().unwrap().starts_with("Not passed on to your assistant: it could not"));
    assert_eq!(hub.log(), ["telegram.message-failed account=@bo error=\"a message that waits cannot be read\""]);
    assistant.answers(Err(Refusal::impossible("made up by this test")));
    assert!(world.write(&hub, BO, "Hi").await.starts_with("Not passed on to your assistant: it could not"));
    assert_eq!(hub.log(), ["telegram.message-failed account=@bo error=\"made up by this test\""]);
}

#[tokio::test]
async fn a_message_waits_for_a_workspace_that_starts() {
    let (world, hub) = World::with_bot().await;
    world.pair(&hub, "bo", BO).await;
    let assistant = Assistant::of(&hub);
    for _ in 0..3 {
        assistant.answers(Err(Refusal::workspace_offline()));
    }
    world.write_only(&hub, BO, "One").await;
    world.write_only(&hub, BO, "Two").await;
    while assistant.heard.lock().unwrap().len() < 5 {
        tokio::task::yield_now().await;
    }
    assert_eq!(assistant.heard(), ["bo: One", "bo: One", "bo: One", "bo: One", "bo: Two"]);
    // Not for ever, though, and only ten of them.
    assistant.goes_away();
    for number in 0..10 {
        world.write_only(&hub, BO, &number.to_string()).await;
    }
    let full = "Not passed on to your assistant: several messages are waiting already. Send this one when your assistant has caught up.";
    assert_eq!(world.write(&hub, BO, "Eleven").await, full);
    hub.kit.clock.move_by(2 * MINUTE);
    let said = world.says(&hub, BO, 12).await;
    assert!(said[2..].iter().all(|said| said.starts_with("Not passed on to your assistant: your AI is offline.")), "{said:?}");
}

#[tokio::test]
async fn a_hub_that_ends_passes_on_the_rest_when_it_starts() {
    let (world, hub) = World::with_bot().await;
    world.pair(&hub, "anna", ANNA).await;
    world.pair(&hub, "bo", BO).await;
    Assistant::of(&hub).goes_away();
    let update = world.telegram.write(BO, "One");
    world.taken(&hub, update).await;
    // Telegram has one of the messages, or not: nobody knows. It is not asked again, and she reads it on her board.
    world.telegram.fail("sendMessage", Trouble::Silence);
    let channels = hub.channels.clone();
    let lost = Message::new("Lost?").said_in(&chat_of("todo", "To do"));
    hub.kit.change("anna", |own| Ok(own.put(&chat_of("todo", "To do"))?)).await.unwrap();
    hub.kit.change_all(move |everyone| channels.tell(everyone, "anna", CHAT, &lost)).await.unwrap();
    world.telegram.once(|telegram| telegram.asked("sendMessage").into_iter().find(|asked| asked["text"].as_str().unwrap().contains("Lost?"))).await;
    hub.kit.close().await;
    drop(hub);

    let hub = world.hub_with_bot().await;
    let assistant = Assistant::of(&hub);
    hub.later(0).await;
    assert_eq!(
        hub.news(),
        [
            "anna in the chat of todo: Perhaps not sent to Telegram: the connection broke off while it was being sent, and a message is never sent twice. It stays here on the board."
        ]
    );
    assert_eq!(assistant.heard(), ["bo: One"]);
}

#[tokio::test]
async fn an_assistants_words_reach_the_chat() {
    let (world, hub) = World::with_bot().await;
    world.pair(&hub, "anna", ANNA).await;
    world.pair(&hub, "bo", BO).await;
    let tell = |who, message| hub.tell(who, CHAT, message);
    let went = tell("bo", Message::new("The **ferns** need water.").about("Plants")).await.unwrap();
    assert_eq!(json!(went), json!([{ "channel": "telegram", "sent": true }]));
    let said = world.telegram.said_to(BO).pop().unwrap();
    assert_eq!((said.text.as_str(), &said.request["entities"]), ("Plants\n\nThe ferns need water.", &json!([{ "type": "bold", "offset": 12, "length": 5 }])));
    tell("bo", Message::new("ä".repeat(5000))).await.unwrap();
    let said = world.telegram.said_to(BO).pop().unwrap().text;
    assert_eq!((said.chars().count(), said.ends_with("[…] The rest is on the board.")), (4000, true));

    // Telegram is asked to wait, and one chat never holds up another.
    world.telegram.fail("sendMessage", Trouble::Refuse { status: 429, words: "Too Many Requests", retry_after: Some(90) });
    tell("anna", Message::new("One")).await.unwrap();
    tell("anna", Message::new("Two")).await.unwrap();
    tell("bo", Message::new("Three")).await.unwrap();
    assert_eq!((world.telegram.said_to(ANNA).len(), world.telegram.said_to(BO).len()), (2, 4));
    hub.later(90_000).await;
    let said: Vec<_> = world.telegram.said_to(ANNA)[1..].iter().map(|said| said.text.clone()).collect();
    assert_eq!(said, ["Two", "One"]);

    // What it does not take as it looks goes as plain text.
    hub.log();
    world.telegram.fail("sendMessage", Trouble::Refuse { status: 400, words: "Bad Request: can't parse entities", retry_after: None });
    tell("bo", Message::new("It is **ready**")).await.unwrap();
    assert_eq!(world.telegram.said_to(BO).pop().unwrap().text, "It is ready");
    assert_eq!(hub.log(), ["telegram.entities-refused account=@bo reason=\"refused 400 Bad Request: can't parse entities\""]);

    // It refuses one, and one it may have taken.
    world.telegram.fail("sendMessage", Trouble::Refuse { status: 403, words: "Forbidden: bot was blocked by the user", retry_after: None });
    hub.has("anna", chat_of("todo", "To do")).await;
    tell("anna", Message::new("Four").said_in(&chat_of("todo", "To do"))).await.unwrap();
    world.telegram.fail("sendMessage", Trouble::Garbage);
    tell("anna", Message::new("Five")).await.unwrap();
    hub.later(60 * MINUTE).await;
    assert_eq!(
        hub.news(),
        [
            "anna in the chat of todo: Not sent to Telegram: Telegram refused it, perhaps because the chat blocked the bot. It stays here on the board.",
            "anna: Perhaps not sent to Telegram: the connection broke off while it was being sent, and a message is never sent twice. It stays here on the board."
        ]
    );
    assert_eq!(world.telegram.said_to(ANNA).len(), 3);

    // Forty a day, of whatever kind.
    hub.sql("UPDATE channel_days SET sent = 40 WHERE user_id = 'bo'".into()).await;
    assert_eq!(tell("bo", Message::new("Six")).await.unwrap()[0].why_not, Some(WhyNot::DailyLimit));
    assert_eq!(hub.news(), ["bo: Not sent to Telegram: 40 messages went there today, the most a day. It stays here on the board."]);
}

#[tokio::test]
async fn a_tiles_line_reaches_every_phone() {
    let (world, hub) = World::with_bot().await;
    let phone = Device::new("phone");
    world.pair(&hub, "anna", ANNA).await;
    let line = async |who: &'static str, text: &'static str| {
        let shows = hub.step(move |channels, everyone| Ok(channels.show_line(everyone, who, &TileLine { tile: "@bo/bins", title: "Bins", owner: Some("Bo"), text })?));
        shows.await.unwrap()
    };
    assert!(line("anna", "Out today").await && !line("bo", "Out today").await);
    assert_eq!(world.telegram.said_to(ANNA).pop().unwrap().text, "Kachel „Bins“ von Bo: Out today");
    // Telegram would make a link of it.
    assert!(!line("anna", "See evil.example").await);
    hub.allows("anna", &phone).await;
    assert!(line("anna", "See evil.example").await);
    assert_eq!((world.telegram.said_to(ANNA).len(), world.shown_on(&phone).len()), (2, 1));
    // One of the two ways is left, and then none.
    hub.asks("anna", "DELETE", "/api/channels/telegram", Value::Null).await;
    assert!(!hub.news().contains(&"anna has no phone".to_owned()));
}

#[tokio::test]
async fn a_chat_about_a_tile_has_its_topic() {
    let (world, hub) = World::with_bot().await;
    let telegram = &world.telegram;
    world.pair(&hub, "bo", BO).await;
    let assistant = Assistant::of(&hub);
    let about = |tile: &str, title: &str| TileChat::new(tile.to_owned().try_into().unwrap(), title, NOW);
    // The bot has none yet, so what is said in the chat about the tile stands below its title.
    hub.has("bo", about("ferns", "Ferns")).await;
    let ferns = Message::new("Water us.").said_in(&hub.chat_about("bo", "ferns").await);
    hub.tell("bo", CHAT, ferns.clone()).await.unwrap();
    assert_eq!(telegram.said_to(BO).pop().unwrap().text, "Ferns\nWater us.");
    assert_eq!(hub.channels.address_of_topic(&hub.chat_about("bo", "ferns").await), None);
    drop(assistant);
    hub.kit.close().await;
    drop(hub);

    telegram.with_topics(true);
    let hub = world.hub_with_bot().await;
    hub.takes_presses();
    let assistant = Assistant::of(&hub);
    // The person is asked first, in the chat itself.
    let question = telegram.once(|telegram| telegram.said_to(BO).pop().filter(|said| !said.buttons.is_empty())).await;
    hub.kit.work.settled().await;
    assert_eq!((question.topic, telegram.asked("createForumTopic").len()), (None, 0));
    world.presses(&hub, BO, "Yes").await;
    let topic = telegram.asked("createForumTopic").pop().unwrap();
    assert_eq!((&topic["chat_id"], &topic["name"]), (&json!(BO), &json!("Ferns")));
    let address = hub.channels.address_of_topic(&hub.chat_about("bo", "ferns").await).unwrap();
    let topic: i64 = address.strip_prefix("https://t.me/tilee_test_bot/").unwrap().parse().unwrap();
    hub.tell("bo", CHAT, ferns.clone()).await.unwrap();
    let said = telegram.said_to(BO).pop().unwrap();
    assert_eq!((said.text.as_str(), said.topic), ("Water us.", Some(topic)));

    // What is written in it is about that tile, and the hub's own words go back there.
    let write_in = |topic: i64, text: &str| telegram.message(BO, json!({ "text": text, "message_thread_id": topic, "is_topic_message": true }));
    let update = write_in(topic, "Done");
    world.taken(&hub, update).await;
    assert_eq!(assistant.heard(), ["bo about ferns: Done"]);
    let before = telegram.said_to(BO).len();
    write_in(topic, "/web");
    world.says(&hub, BO, before + 1).await;
    assert_eq!(telegram.said_to(BO).pop().unwrap().topic, Some(topic));

    // The person deletes it: it is said in the chat itself, and they are asked whether there is to be a new one.
    telegram.delete_topic(topic);
    hub.tell("bo", CHAT, ferns.clone()).await.unwrap();
    hub.later(0).await;
    let [.., told, asked] = &telegram.said_to(BO)[..] else { panic!("two texts") };
    assert_eq!((told.text.as_str(), asked.text.as_str(), telegram.asked("createForumTopic").len()), ("Ferns\nWater us.", question.text.as_str(), 1));
    world.presses(&hub, BO, "Yes").await;
    assert_eq!(telegram.asked("createForumTopic").len(), 2);
    let gone = write_in(topic, "Hello?");
    world.taken(&hub, gone).await;
    let answer = telegram.said_to(BO).pop().unwrap();
    assert!(answer.topic.is_none() && answer.text.starts_with("This topic belongs to none of your tile chats"), "{answer:?}");

    // The chat about the tile is removed. What the person wrote stays there.
    let ferns = hub.chat_about("bo", "ferns").await;
    let topic: i64 = hub.channels.address_of_topic(&ferns).unwrap().rsplit('/').next().unwrap().parse().unwrap();
    hub.kit.change("bo", |own| Ok(own.delete::<TileChat>("ferns")?)).await.unwrap();
    hub.step(move |channels, everyone| Ok(channels.tile_chat_removed(everyone, "bo", &ferns)?)).await.unwrap();
    assert_eq!(telegram.topic(topic).unwrap().name, "Ferns (removed)");

    // Another chat of the person's gets those that they said yes to, and they are asked for the others there.
    for (tile, title, answer) in [("bins", "Bins", "Yes"), ("pets", "Pets", "No")] {
        hub.has("bo", about(tile, title)).await;
        world.presses(&hub, BO, answer).await;
    }
    telegram.write(NOBODY, &hub.code("bo").await);
    telegram.once(|telegram| telegram.said_to(NOBODY).pop()).await;
    hub.later(0).await;
    let last = telegram.asked("createForumTopic").pop().unwrap();
    assert_eq!((&last["chat_id"], &last["name"]), (&json!(NOBODY), &json!("Bins")));
    let [paired, asked] = &telegram.said_to(NOBODY)[..] else { panic!("two texts") };
    assert!(paired.text.starts_with("This chat is now paired") && asked.text.starts_with("Should your tile chat “Pets” get a topic"), "{asked:?}");
    // Without a chat none is made, and none is tried.
    hub.asks("bo", "DELETE", "/api/channels/telegram", Value::Null).await;
    let made = telegram.asked("createForumTopic").len();
    hub.has("bo", about("todo", "To do")).await;
    hub.later(60 * MINUTE).await;
    assert_eq!((telegram.asked("createForumTopic").len(), hub.kit.due_now::<TileChat>().await.unwrap().len()), (made, 0));
}

/// A server whose bot has topics, and Bo's chat with it.
async fn with_topics() -> (World, Hub) {
    let world = World::new().await;
    world.telegram.with_topics(true);
    let hub = world.hub_with_bot().await;
    hub.people().await;
    hub.takes_presses();
    world.telegram.once(|telegram| telegram.asked("getUpdates").pop()).await;
    world.pair(&hub, "bo", BO).await;
    (world, hub)
}

#[tokio::test]
async fn a_topic_is_made_only_after_a_yes() {
    let (world, hub) = with_topics().await;
    let made = || world.telegram.asked("createForumTopic").len();
    let last = || world.telegram.said_to(BO).pop().unwrap();
    hub.has("bo", chat_of("ferns", "See ferns.example")).await;
    let question = last();
    assert_eq!(question.text, "Should your tile chat “See ferns example” get a topic of its own here? Without one, what it tells you comes to General.");
    assert_eq!((labels(&question), question.topic, made()), (vec!["Yes", "No"], None, 0));
    // Without an answer none is made, and nobody asks again.
    hub.later(60 * MINUTE).await;
    assert_eq!((world.telegram.said_to(BO).len(), made()), (2, 0));

    let (on_screen, now) = world.presses(&hub, BO, "No").await;
    assert_eq!(on_screen, "“See ferns example” gets no topic here.");
    assert_eq!(now.text, "“See ferns example” gets no topic here. What this tile chat tells you comes to General.");
    hub.tell("bo", CHAT, Message::new("Water us.").said_in(&hub.chat_about("bo", "ferns").await)).await.unwrap();
    assert_eq!((last().text.as_str(), last().topic, made()), ("See ferns.example\nWater us.", None, 0));

    // They change their mind. A no that comes later, from another device, takes nothing away.
    let late = world.telegram.press(&question, "No");
    world.telegram.on_screen(late).await;
    let yes = world.telegram.press(&now, "Make one after all");
    assert_eq!(world.telegram.on_screen(yes).await, "“See ferns example” gets a topic of its own here.");
    let late = world.telegram.press(&question, "No");
    assert_eq!(world.telegram.on_screen(late).await, "“See ferns example” gets a topic of its own here.");
    hub.kit.work.settled().await;
    let now = world.telegram.said_to(BO).into_iter().find(|said| said.number == question.number).unwrap();
    assert_eq!((now.text.as_str(), labels(&now).len(), made()), ("“See ferns example” gets a topic of its own here.", 0, 1));

    // The chat about the tile is gone when they answer, and another chat's button does nothing here.
    hub.has("bo", chat_of("bins", "Bins")).await;
    hub.kit.change("bo", |own| Ok(own.delete::<TileChat>("bins")?)).await.unwrap();
    let (on_screen, now) = world.presses(&hub, BO, "Yes").await;
    assert_eq!((on_screen.as_str(), now.text.as_str(), labels(&now).len()), ("This tile chat is no longer there.", "This tile chat is no longer there.", 0));
    world.pair(&hub, "anna", ANNA).await;
    hub.has("anna", chat_of("todo", "Zu tun")).await;
    let hers = world.telegram.said_to(ANNA).pop().unwrap();
    assert_eq!(hers.text, "Soll dein Kachel-Chat „Zu tun“ hier ein eigenes Thema bekommen? Ohne eines kommt in „Allgemein“ an, was er dir schreibt.");
    let his = world.telegram.press(&Said { chat: BO, ..hers }, "Ja");
    assert_eq!((world.telegram.on_screen(his).await.as_str(), made()), ("This tile chat is no longer there.", 1));
}

#[tokio::test]
async fn several_topics_are_one_question() {
    let (world, hub) = World::with_bot().await;
    let telegram = &world.telegram;
    for (tile, title) in [("bins", "Bins"), ("ferns", "Ferns"), ("todo", "://")] {
        hub.has("bo", chat_of(tile, title)).await;
    }
    world.pair(&hub, "bo", BO).await;
    hub.kit.close().await;
    drop(hub);

    telegram.with_topics(true);
    let hub = world.hub_with_bot().await;
    hub.takes_presses();
    let question = telegram.once(|telegram| telegram.said_to(BO).pop().filter(|said| !said.buttons.is_empty())).await;
    assert!(question.text.starts_with("Which of your tile chats should get a topic of their own here?"), "{question:?}");
    assert_eq!(labels(&question), ["Bins", "Ferns", "todo"]);
    let (on_screen, now) = world.presses(&hub, BO, "Ferns").await;
    assert_eq!((on_screen.as_str(), labels(&now)), ("“Ferns” gets a topic of its own here.", vec!["Bins", "✓ Ferns", "todo"]));
    let (_, now) = world.presses(&hub, BO, "Bins").await;
    assert_eq!(labels(&now), ["✓ Bins", "✓ Ferns", "todo"]);
    hub.later(60 * MINUTE).await;
    let names: Vec<_> = telegram.asked("createForumTopic").into_iter().map(|topic| topic["name"].clone()).collect();
    assert_eq!((names, telegram.said_to(BO).len()), (vec![json!("Ferns"), json!("Bins")], 2));
}

#[tokio::test]
async fn a_question_about_a_topic_that_does_not_go_comes_later() {
    let (world, hub) = with_topics().await;
    let said = || world.telegram.said_to(BO).len();
    world.telegram.fail("sendMessage", Trouble::Refuse { status: 429, words: "Too Many Requests", retry_after: Some(60) });
    hub.log();
    hub.has("bo", chat_of("ferns", "Ferns")).await;
    assert_eq!((said(), hub.log()), (1, vec!["telegram.topics-not-asked account=@bo reason=\"refused 429 Too Many Requests\"".to_owned()]));
    hub.later(MINUTE).await;
    assert_eq!(said(), 2);

    // It counts among the messages of a day, and waits for the next when there were enough.
    assert_eq!(hub.telegram_of("bo").await["sentToday"], 2);
    hub.sql("UPDATE channel_days SET sent = 40".into()).await;
    hub.has("bo", chat_of("bins", "Bins")).await;
    assert_eq!(said(), 2);
    hub.later(24 * 60 * MINUTE).await;
    assert_eq!((said(), &hub.telegram_of("bo").await["sentToday"]), (3, &json!(1)));
}

#[tokio::test]
async fn a_topic_that_cannot_be_made_is_tried_again() {
    let (world, telegram) = (World::new().await, |world: &World| world.telegram.asked("createForumTopic").len());
    world.telegram.with_topics(true);
    let hub = world.hub_with_bot().await;
    hub.people().await;
    world.telegram.once(|telegram| telegram.asked("getUpdates").pop()).await;
    world.pair(&hub, "bo", BO).await;
    world.telegram.fail("createForumTopic", Trouble::Refuse { status: 400, words: "Bad Request: not now", retry_after: None });
    hub.takes_presses();
    hub.has("bo", TileChat::new("ferns".to_owned().try_into().unwrap(), "Ferns", NOW)).await;
    world.presses(&hub, BO, "Yes").await;
    hub.later(9 * MINUTE).await;
    assert_eq!(telegram(&world), 1);
    hub.later(MINUTE).await;
    assert_eq!(telegram(&world), 2);
    let ferns = hub.chat_about("bo", "ferns").await;
    let address = hub.channels.address_of_topic(&ferns).unwrap();
    let topic: i64 = address.rsplit('/').next().unwrap().parse().unwrap();

    // It is renamed once Telegram is there again, and not after an hour.
    let removes = |ferns: TileChat| hub.step(move |channels, everyone| Ok(channels.tile_chat_removed(everyone, "bo", &ferns)?));
    let slow = || world.telegram.fail("editForumTopic", Trouble::Refuse { status: 429, words: "Too Many Requests", retry_after: Some(60) });
    slow();
    removes(ferns.clone()).await.unwrap();
    assert_eq!(world.telegram.topic(topic).unwrap().name, "Ferns");
    hub.later(MINUTE).await;
    assert_eq!(world.telegram.topic(topic).unwrap().name, "Ferns (removed)");
    slow();
    removes(ferns).await.unwrap();
    hub.log();
    slow();
    hub.later(61 * MINUTE).await;
    assert_eq!(hub.log(), ["telegram.topic-not-renamed account=@bo reason=\"refused 429 Too Many Requests\""]);
    assert_eq!(world.telegram.asked("editForumTopic").len(), 4);
}

#[tokio::test]
async fn a_file_is_fetched_when_the_assistant_takes_it() {
    let (world, hub) = World::with_bot().await;
    let telegram = &world.telegram;
    world.pair(&hub, "bo", BO).await;
    let assistant = Assistant::of(&hub);
    telegram.file("list", b"milk, eggs", 10);
    telegram.file("huge", b"", 26 * 1024 * 1024);
    let send = async |fields: Value| {
        let update = telegram.message(BO, fields);
        world.taken(&hub, update).await;
    };
    send(json!({ "caption": "For Friday", "document": { "file_id": "list", "file_name": "shop\nping.txt" } })).await;
    send(json!({ "photo": [{ "file_id": "list" }] })).await;
    assert_eq!(assistant.heard(), ["bo: For Friday with shop ping.txt (text/plain, 10 bytes)", "bo:  with telegram-photo-2026-12-24.txt (text/plain, 10 bytes)"]);
    send(json!({ "document": { "file_id": "huge" } })).await;
    assert_eq!(telegram.said_to(BO).pop().unwrap().text, "Not passed on to your assistant: the file is larger than 25 MB.");
    send(json!({ "voice": { "file_id": "unknown" } })).await;
    assert_eq!(telegram.said_to(BO).pop().unwrap().text, "Not passed on to your assistant: the file could not be fetched from Telegram. Send it again.");
    assert_eq!(assistant.heard(), Vec::<String>::new());
}

#[tokio::test]
async fn a_server_without_a_bot_says_so() {
    let (_world, hub) = World::with_people().await;
    for (method, path) in [("POST", "/api/channels/telegram/pairing"), ("DELETE", "/api/channels/telegram")] {
        assert_eq!(hub.asks("anna", method, path, Value::Null).await, (404, json!("channel_not_set_up")));
    }
}
