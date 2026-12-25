//! The server's bot against a stand-in for Telegram.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::json;
use tempfile::TempDir;
use tilee_log::Log;
use tilee_net::{Bot, BotSettings, Button, Came, Heard, Net, OurFile, Parts, Place, TheirFile, Undone, Update, Words};
use tilee_stand_ins::{BOT_NAME, TelegramStandIn, Trouble};
use tokio::time::{Instant, timeout};

const ANN: i64 = 7001;
const CHAT: Place = Place { chat: ANN, topic: None };

struct World {
    telegram: TelegramStandIn,
    bot: Bot,
    folder: TempDir,
    log: Arc<Mutex<Vec<String>>>,
}

impl World {
    /// With a patience that makes a minute of the server a second here.
    async fn new() -> Self {
        let telegram = TelegramStandIn::start().await;
        let folder = tempfile::tempdir().unwrap();
        std::fs::write(folder.path().join("token"), format!("{}\n", telegram.token())).unwrap();
        let log = Arc::<Mutex<Vec<String>>>::default();
        let lines = log.clone();
        let net = Net::new(Parts { patience: Duration::from_millis(333), ..Parts::default() }).unwrap();
        let settings = BotSettings { token_file: folder.path().join("token"), url: telegram.url().parse().unwrap(), file_most: 1000 };
        let bot = Bot::new(settings, net, Log::new(Box::new(move |line| lines.lock().unwrap().push(line)))).unwrap();
        Self { telegram, bot, folder, log }
    }

    fn logged(&self, event: &str) -> usize {
        self.log.lock().unwrap().iter().filter(|line| line.contains(event)).count()
    }
}

/// The updates of an answer that has some, and the number after them.
async fn updates(listening: &mut tilee_net::Listening, from: i64) -> (Vec<Update>, i64) {
    loop {
        if let Heard::Updates { updates, next } = timeout(Duration::from_secs(20), listening.next(from)).await.unwrap() {
            return (updates, next);
        }
    }
}

fn text(update: &Update) -> &str {
    let Came::Message(message) = &update.came else { panic!("{update:?}") };
    &message.text
}

#[tokio::test]
async fn words_arrive_as_they_are_meant() {
    let world = World::new().await;
    let World { telegram, bot, .. } = &world;
    bot.say(CHAT, Words::Plain("a_b **c** https://example.org")).await.unwrap();
    bot.say(CHAT, Words::Markdown { heading: Some("*Sourdough*"), text: "Feed it **now**" }).await.unwrap();
    let rows = [vec![Button { label: "Yes".into(), data: "ask:1:0".into() }, Button { label: "No".into(), data: "ask:1:1".into() }]];
    bot.say(CHAT, Words::Buttons { text: "Lunch?", rows: &rows }).await.unwrap();
    let [plain, formatted, question] = telegram.said_to(ANN).try_into().unwrap();
    assert_eq!((&plain.text[..], &plain.request["entities"]), ("a_b **c** https://example.org", &json!(null)));
    assert_eq!((&formatted.text[..], &formatted.request["entities"]), ("*Sourdough*\nFeed it now", &json!([{ "type": "bold", "offset": 20, "length": 3 }])));
    assert_eq!(question.buttons, [[("Yes".to_owned(), "ask:1:0".to_owned()), ("No".to_owned(), "ask:1:1".to_owned())]]);
    for said in [plain, formatted, question] {
        assert_eq!((&said.request["parse_mode"], &said.request["link_preview_options"]), (&json!(null), &json!({ "is_disabled": true })));
    }
}

#[tokio::test]
async fn words_whose_form_is_refused_arrive_without_it() {
    let world = World::new().await;
    let World { telegram, bot, .. } = &world;
    let words = Words::Markdown { heading: None, text: "It is **ready**" };
    let refusal = Trouble::Refuse { status: 400, words: "Bad Request: can't parse entities", retry_after: None };
    telegram.fail("sendMessage", refusal.clone());
    assert_eq!(bot.say(CHAT, words).await.unwrap().unwrap().reason(), "400, Bad Request: can't parse entities");
    let said = telegram.said_to(ANN);
    assert_eq!((said.len(), &said[0].text[..], &said[0].request["entities"]), (1, "It is ready", &json!(null)));
    // What had none is not said again, and no other refusal is about them.
    telegram.fail("sendMessage", refusal);
    assert_eq!(bot.say(CHAT, Words::Plain("x")).await.unwrap_err().undone, Undone::Refused);
    telegram.fail("sendMessage", Trouble::Refuse { status: 429, words: "Too Many Requests", retry_after: Some(7) });
    let failure = bot.say(CHAT, words).await.unwrap_err();
    assert_eq!((failure.undone, failure.reason()), (Undone::NotYet { after: Some(Duration::from_secs(7)) }, "429, Too Many Requests".into()));
    assert_eq!(telegram.asked("sendMessage").len(), 4);
}

#[tokio::test]
async fn it_is_known_whether_something_may_have_been_said() {
    let world = World::new().await;
    let World { telegram, bot, folder, .. } = &world;
    let undone = async |trouble| {
        telegram.fail("sendMessage", trouble);
        bot.say(CHAT, Words::Plain("hello")).await.unwrap_err().undone
    };
    assert_eq!(undone(Trouble::Silence).await, Undone::Perhaps);
    assert_eq!(undone(Trouble::Garbage).await, Undone::Perhaps);
    assert_eq!(undone(Trouble::Huge(2_000_000)).await, Undone::Perhaps);
    assert_eq!(undone(Trouble::Refuse { status: 502, words: "Bad Gateway", retry_after: None }).await, Undone::Perhaps);
    assert_eq!(undone(Trouble::Refuse { status: 403, words: "Forbidden: bot was blocked by the user", retry_after: None }).await, Undone::Refused);
    // Without its token the bot says nothing, and with a new one it needs no restart.
    let token = folder.path().join("token");
    std::fs::remove_file(&token).unwrap();
    let failure = bot.say(CHAT, Words::Plain("hello")).await.unwrap_err();
    assert_eq!((failure.undone, failure.to_string()), (Undone::NotYet { after: None }, "token ENOENT".into()));
    std::fs::write(&token, telegram.token()).unwrap();
    bot.say(CHAT, Words::Plain("hello")).await.unwrap();
    let bot = bot.clone();
    drop(world);
    assert_eq!(bot.say(CHAT, Words::Plain("hello")).await.unwrap_err().undone, Undone::NotYet { after: None });
}

#[tokio::test]
async fn a_bot_needs_a_token() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("token");
    let problem = || {
        let settings = BotSettings { token_file: file.clone(), url: "https://api.telegram.org".parse().unwrap(), file_most: 1 };
        Bot::new(settings, Net::new(Parts::default()).unwrap(), Log::to_stdout()).err().map(|problem| problem.to_string())
    };
    assert_eq!(problem().as_deref(), Some("ENOENT"));
    let secret = "s".repeat(35);
    for (text, expected) in
        [("", Some("not a token")), ("123456789:short", Some("not a token")), (&format!("1:{secret}"), Some("not a token")), (&format!("123456789:{secret}\r\n"), None)]
    {
        std::fs::write(&file, text).unwrap();
        assert_eq!(problem().as_deref(), expected);
    }
}

#[tokio::test]
async fn what_people_write_is_heard_once_and_in_order() {
    let world = World::new().await;
    let World { telegram, bot, .. } = &world;
    let mut listening = bot.listen();
    assert_eq!(listening.next(0).await, Heard::Itself { name: BOT_NAME.into(), topics: false });
    telegram.write(ANN, "one");
    let last = telegram.write(ANN, "two");
    let (heard, next) = updates(&mut listening, 0).await;
    assert_eq!((heard.iter().map(text).collect::<Vec<_>>(), next), (vec!["one", "two"], last + 1));
    // Whoever did not keep the number hears it again.
    assert_eq!(updates(&mut listening, 0).await.0, heard);
    let ((heard, _), ()) = tokio::join!(updates(&mut listening, next), async {
        telegram.once(|telegram| telegram.asked("getUpdates").iter().find(|question| question["offset"] == next).cloned()).await;
        telegram.write(ANN, "three");
    });
    assert_eq!(heard.iter().map(text).collect::<Vec<_>>(), ["three"]);
    // Something that is none of the hub's business moves the number on all the same.
    let number = telegram.update(json!({ "poll": {} }));
    assert_eq!(updates(&mut listening, number).await, (vec![], number + 1));
}

#[tokio::test]
async fn the_bot_says_again_who_it_is() {
    let world = World::new().await;
    let World { telegram, bot, .. } = &world;
    let mut listening = bot.listen();
    assert_eq!(listening.next(0).await, Heard::Itself { name: BOT_NAME.into(), topics: false });
    telegram.with_topics(true);
    // Ten minutes, of ten seconds here.
    assert_eq!(timeout(Duration::from_secs(20), listening.next(0)).await.unwrap(), Heard::Itself { name: BOT_NAME.into(), topics: true });
}

#[tokio::test]
async fn listening_outlasts_trouble_without_hurry() {
    let world = World::new().await;
    let World { telegram, bot, .. } = &world;
    let mut listening = bot.listen();
    listening.next(0).await;
    let began = Instant::now();
    telegram.fail("getUpdates", Trouble::Garbage);
    telegram.fail("getUpdates", Trouble::Refuse { status: 500, words: "Internal Server Error", retry_after: None });
    telegram.fail("getUpdates", Trouble::Refuse { status: 429, words: "Too Many Requests", retry_after: Some(1) });
    telegram.fail("getUpdates", Trouble::Refuse { status: 409, words: "Conflict: terminated by other getUpdates request", retry_after: None });
    telegram.fail("getUpdates", Trouble::Huge(9_000_000));
    telegram.fail("getUpdates", Trouble::Huge(9_000_000));
    telegram.write(ANN, "still there?");
    let (heard, _) = updates(&mut listening, 0).await;
    assert_eq!(heard.iter().map(text).collect::<Vec<_>>(), ["still there?"]);
    // A second as Telegram said it, half a second for the conflict, and a second after the fifth failure.
    assert!(began.elapsed() > Duration::from_millis(2400), "{:?}", began.elapsed());
    assert_eq!((telegram.asked("getUpdates").len(), world.logged("telegram.poll-failed"), world.logged("telegram.polling-again")), (7, 5, 1));
}

#[tokio::test]
async fn a_failure_that_lasts_is_not_logged_each_time() {
    let world = World::new().await;
    let mut listening = world.bot.listen();
    for _ in 0..4 {
        world.telegram.fail("getMe", Trouble::Garbage);
    }
    listening.next(0).await;
    assert_eq!((world.telegram.asked("getMe").len(), world.logged("telegram.poll-failed")), (5, 1));
}

#[tokio::test]
async fn an_update_that_is_too_large_is_passed_over() {
    let world = World::new().await;
    let World { telegram, bot, .. } = &world;
    let mut listening = bot.listen();
    let first = telegram.write(ANN, "before");
    let large = telegram.write(ANN, &"x".repeat(9_000_000));
    telegram.write(ANN, "after");
    let (heard, next) = updates(&mut listening, 0).await;
    assert_eq!((heard.iter().map(text).collect::<Vec<_>>(), next), (vec!["before"], first + 1));
    let (heard, next) = updates(&mut listening, next).await;
    assert_eq!((heard, next), (vec![Update { number: large, came: Came::TooLarge { chat: Some(ANN) } }], large + 1));
    assert_eq!(updates(&mut listening, next).await.0.iter().map(text).collect::<Vec<_>>(), ["after"]);
}

#[tokio::test]
async fn files_go_as_photos_where_telegram_takes_them() {
    let world = World::new().await;
    let World { telegram, bot, .. } = &world;
    let picture = OurFile { name: "Käse \"1\".png", kind: "image/png", bytes: b"\x89PNG\r\n--\xff\x00", still: Some((400, 300)) };
    bot.give(CHAT, picture).await.unwrap();
    bot.give(CHAT, OurFile { still: None, ..picture }).await.unwrap();
    // One that it does not take after all is a file.
    telegram.fail("sendPhoto", Trouble::Refuse { status: 400, words: "Bad Request: PHOTO_INVALID_DIMENSIONS", retry_after: None });
    bot.give(CHAT, picture).await.unwrap();
    let given = telegram.given_to(ANN);
    assert_eq!(given.iter().map(|file| &file.method[..]).collect::<Vec<_>>(), ["sendPhoto", "sendDocument", "sendDocument"]);
    for file in given {
        assert_eq!((&file.name[..], &file.kind[..], &file.bytes[..], file.topic), ("Käse %221%22.png", "image/png", picture.bytes, None));
    }
    telegram.fail("sendPhoto", Trouble::Refuse { status: 403, words: "Forbidden", retry_after: None });
    assert_eq!(bot.give(CHAT, picture).await.unwrap_err().undone, Undone::Refused);
}

#[tokio::test]
async fn a_file_is_fetched_up_to_the_size_that_the_hub_takes() {
    let world = World::new().await;
    let World { telegram, bot, .. } = &world;
    let sent = |id: &str, size| TheirFile { id: id.into(), size, name: None, kind: "document".into() };
    telegram.file("small", &[7; 1000], 1000);
    telegram.file("large", &[7; 1001], 1001);
    telegram.file("liar", &[7; 1001], 5);
    assert_eq!(bot.fetch(&sent("small", Some(1000))).await.unwrap(), vec![7; 1000]);
    assert_eq!(bot.fetch(&sent("small", Some(1001))).await.unwrap_err().undone, Undone::TooLarge);
    assert_eq!(bot.fetch(&sent("large", None)).await.unwrap_err().undone, Undone::TooLarge);
    assert_eq!(bot.fetch(&sent("liar", Some(5))).await.unwrap_err().undone, Undone::TooLarge);
    assert_eq!(bot.fetch(&sent("unknown", None)).await.unwrap_err().undone, Undone::Refused);
}

#[tokio::test]
async fn a_press_is_answered_on_the_screen_and_in_the_message() {
    let world = World::new().await;
    let World { telegram, bot, .. } = &world;
    let rows = [vec![Button { label: "Yes".into(), data: "ask:1:0".into() }]];
    bot.say(CHAT, Words::Buttons { text: "Lunch?", rows: &rows }).await.unwrap();
    let mut listening = bot.listen();
    let mut from = 0;
    for _ in 0..2 {
        let shown = telegram.press(&telegram.said_to(ANN)[0], "Yes");
        let (heard, next) = updates(&mut listening, from).await;
        from = next;
        let Came::Press(press) = &heard[0].came else { panic!("{heard:?}") };
        assert_eq!((press.chat, &press.data[..]), (ANN, "ask:1:0"));
        // The second time the message says it already, which is as good.
        bot.answer(press, "You said yes", Some(Words::Buttons { text: "Lunch? Yes.", rows: &rows })).await.unwrap();
        assert_eq!(telegram.on_screen(shown).await, "You said yes");
        assert_eq!(telegram.said_to(ANN)[0].text, "Lunch? Yes.");
    }
}

#[tokio::test]
async fn topics_are_made_named_and_deleted() {
    let world = World::new().await;
    let World { telegram, bot, .. } = &world;
    assert_eq!(bot.open_topic(ANN, "Sourdough").await.unwrap_err().undone, Undone::Refused);
    telegram.with_topics(true);
    let topic = bot.open_topic(ANN, &"ä".repeat(200)).await.unwrap();
    let place = Place { chat: ANN, topic: Some(topic) };
    bot.say(place, Words::Plain("in it")).await.unwrap();
    bot.rename_topic(ANN, topic, "Sourdough (removed)").await.unwrap();
    assert_eq!((telegram.said_to(ANN)[0].topic, telegram.topic(topic).unwrap().name), (Some(topic), "Sourdough (removed)".into()));
    bot.delete_topic(ANN, topic).await.unwrap();
    assert_eq!(bot.say(place, Words::Markdown { heading: None, text: "**gone**" }).await.unwrap_err().undone, Undone::NoTopic);
    assert_eq!(bot.give(place, OurFile { name: "a.txt", kind: "text/plain", bytes: b"a", still: None }).await.unwrap_err().undone, Undone::NoTopic);
    assert_eq!(telegram.said_to(ANN).len(), 1);
}

#[tokio::test]
async fn the_token_is_told_to_nobody() {
    let world = World::new().await;
    let World { telegram, bot, .. } = &world;
    let secret = telegram.token().split_once(':').unwrap().1;
    let mut told = Vec::new();
    for trouble in [Trouble::Silence, Trouble::Garbage, Trouble::Huge(9_000_000), Trouble::Refuse { status: 400, words: "Bad Request", retry_after: None }] {
        telegram.fail("sendMessage", trouble.clone());
        told.push(bot.say(CHAT, Words::Plain("x")).await.unwrap_err());
        telegram.fail("getMe", trouble);
    }
    told.push(bot.fetch(&TheirFile { id: "unknown".into(), size: None, name: None, kind: "photo".into() }).await.unwrap_err());
    bot.listen().next(0).await;
    assert_eq!((told.len(), world.logged("telegram.poll-failed")), (5, 4));
    let told = format!("{told:?} {:?}", world.log.lock().unwrap());
    assert!(!told.contains(secret), "{told}");
}
