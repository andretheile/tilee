//! The files that an assistant gave, which go along with what it says.

use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use tilee_channels::{Channel, FileRef, GivenFile, KnownFile, Message, TileChat, To};
use tilee_stand_ins::{Device, Given, Trouble};

use crate::chat_of;
use crate::hub::{Hub, MINUTE, NOW, World};
use crate::telegram::{ANNA, BO, CHAT};

const PICTURE: &str = "file:aaaaaaaaaaaaaaaaaaaaaaaa";
const NOTES: &str = "file:bbbbbbbbbbbbbbbbbbbbbbbb";
/// It is known what it was called, and it is there no more.
const OLD: &str = "file:cccccccccccccccccccccccc";
const NOBODYS: &str = "file:dddddddddddddddddddddddd";

/// Somebody who has the same files for everybody, and those that were deleted since.
fn keeps_files(hub: &Hub) -> Arc<Mutex<Vec<String>>> {
    let deleted = Arc::<Mutex<Vec<String>>>::default();
    let is_deleted = Arc::clone(&deleted);
    hub.channels.files(
        |_, _, file| {
            let known = |name: &str, may_go| Ok(Some(KnownFile { name: name.to_owned(), may_go }));
            match &file.to_string()[..] {
                PICTURE => known("plan \"A\".png", true),
                NOTES => known("notes.txt", true),
                OLD => known("old.txt", false),
                _ => Ok(None),
            }
        },
        move |_, file| {
            let (name, kind, still) = if file.to_string() == PICTURE { ("plan \"A\".png", "image/png", Some((40, 30))) } else { ("notes.txt", "text/plain", None) };
            let is_there = !is_deleted.lock().unwrap().contains(&file.to_string());
            std::future::ready(Ok(is_there.then(|| GivenFile { name: name.into(), kind: kind.into(), bytes: file.to_string().into(), still })))
        },
    );
    deleted
}

fn files(all: &[&str]) -> Vec<FileRef> {
    all.iter().map(|file| (*file).to_owned().try_into().unwrap()).collect()
}

fn given(given: &[Given]) -> Vec<(&str, &str, &str, Option<i64>)> {
    given.iter().map(|given| (&given.method[..], &given.name[..], str::from_utf8(&given.bytes).unwrap(), given.topic)).collect()
}

const ALL_THREE: To<'static> = To::These(&[Channel::Telegram, Channel::Mail, Channel::Device]);

#[tokio::test]
async fn files_go_along_with_a_message() {
    let (world, hub) = World::with_bot().await;
    world.pair(&hub, "anna", ANNA).await;
    keeps_files(&hub);
    let phone = Device::new("phone");
    hub.allows("anna", &phone).await;
    hub.asks("anna", "PATCH", "/api/channels/mail", json!({ "on": true })).await;

    // Those that an answer names, where a person reads what they are called.
    let answer = format!("Here: {PICTURE}, {OLD}, **{NOTES}**, {NOBODYS} and {PICTURE}.");
    let went = hub.tell("anna", ALL_THREE, Message::new(&answer[..]).with_named_files()).await.unwrap();
    assert_eq!(json!(went), json!([{ "channel": "telegram", "sent": true }, { "channel": "mail", "sent": true }, { "channel": "device", "sent": true }]));
    assert_eq!(went[0].text, answer);
    let read = format!("Here: [plan \"A\".png], [old.txt], [notes.txt], {NOBODYS} and [plan \"A\".png].");
    assert_eq!(world.telegram.said_to(ANNA).pop().unwrap().text, read);
    assert_eq!(given(&world.telegram.given_to(ANNA)), [("sendPhoto", "plan %22A%22.png", PICTURE, None), ("sendDocument", "notes.txt", NOTES, None)]);
    let below = "Dateien dazu, auf deinem Board im Chat des Assistenten unter dieser Nachricht: plan \"A\".png, notes.txt";
    let mail = world.relay.mails().pop().unwrap().text;
    assert!(mail.contains(&read) && mail.contains(below), "{mail}");
    assert_eq!(world.shown_on(&phone)[0][1], read);

    // Those that an assistant tells. The board shows them under what it told.
    let told = hub.tell("anna", CHAT, Message::new("Look").with_files(files(&[NOTES, NOTES]))).await.unwrap();
    assert_eq!((told[0].text.clone(), world.telegram.given_to(ANNA).len()), (format!("Look\n\n{NOTES}"), 3));
    for missing in [OLD, NOBODYS] {
        let refused = hub.tell("anna", CHAT, Message::new("Look").with_files(files(&[NOTES, missing]))).await.unwrap_err();
        assert_eq!(refused.to_string(), format!("unknown_file: there is no active given file \"{missing}\" for this account"));
    }
    // None goes along with a message that says nothing of them.
    hub.tell("anna", CHAT, Message::new(answer)).await.unwrap();
    assert_eq!((world.telegram.given_to(ANNA).len(), hub.news()), (3, Vec::<String>::new()));

    // Each is one of the day's messages.
    hub.sql("UPDATE channel_days SET sent = 38 WHERE channel = 'telegram'".into()).await;
    let went = hub.tell("anna", CHAT, Message::new("Look").said_in(&chat_of("todo", "To do")).with_files(files(&[NOTES, PICTURE]))).await.unwrap();
    assert_eq!(json!(went), json!([{ "channel": "telegram", "sent": true, "filesNotSent": [{ "ref": PICTURE, "reason": "daily_limit" }] }]));
    assert_eq!(
        hub.news(),
        [
            "anna in the chat of todo: The file plan \"A\".png was not sent to Telegram: 40 messages went there today, the most a day, and each file is one of them. It is here on the board."
        ]
    );
}

#[tokio::test]
async fn a_file_that_does_not_go_is_told_by_its_name() {
    let (world, hub) = World::with_bot().await;
    let telegram = &world.telegram;
    world.pair(&hub, "bo", BO).await;
    let deleted = keeps_files(&hub);
    let look = |file: &str| hub.tell("bo", CHAT, Message::new("Look").with_files(files(&[file])));
    let refuse = |status, words, retry_after| Trouble::Refuse { status, words, retry_after };

    telegram.fail("sendDocument", refuse(400, "Bad Request: wrong file", None));
    look(NOTES).await.unwrap();
    assert_eq!(hub.news(), ["bo: The text went to Telegram, but not the file notes.txt: Telegram refused it (400, Bad Request: wrong file). It is here on the board."]);
    telegram.fail("sendDocument", Trouble::Garbage);
    look(NOTES).await.unwrap();
    assert_eq!(
        hub.news(),
        [
            "bo: The text went to Telegram; the file notes.txt perhaps did not: the connection broke off while it was being sent, and nothing is sent twice. It is here on the board."
        ]
    );
    // It was deleted between the text and the file.
    telegram.fail("sendMessage", refuse(429, "Too Many Requests", Some(1)));
    look(NOTES).await.unwrap();
    deleted.lock().unwrap().push(NOTES.into());
    hub.later(1000).await;
    assert_eq!(hub.news(), ["bo: The text went to Telegram, but not the file notes.txt: it was deleted before it could go."]);
    assert_eq!((telegram.said_to(BO).len(), telegram.given_to(BO).len()), (4, 0));

    // One waits as long as Telegram says, and goes no more after an hour.
    telegram.fail("sendPhoto", refuse(429, "Too Many Requests", Some(20)));
    look(PICTURE).await.unwrap();
    hub.later(20_000).await;
    assert_eq!(telegram.given_to(BO).len(), 1);
    telegram.fail("sendPhoto", refuse(429, "Too Many Requests", Some(20)));
    look(PICTURE).await.unwrap();
    hub.later(60 * MINUTE).await;
    assert_eq!(hub.news(), ["bo: The text went to Telegram, but not the file plan \"A\".png: Telegram could not be reached for too long. It is here on the board."]);

    // A text that does not go takes its files with it, and is all that the board says something of.
    telegram.fail("sendMessage", refuse(403, "Forbidden: bot was blocked by the user", None));
    look(PICTURE).await.unwrap();
    telegram.fail("sendMessage", refuse(429, "Too Many Requests", Some(20)));
    look(PICTURE).await.unwrap();
    hub.later(60 * MINUTE).await;
    let news = hub.news();
    assert!(news.len() == 2 && news[0].starts_with("bo: Not sent to Telegram: Telegram refused it") && news[1].starts_with("bo: Not sent to Telegram: "), "{news:?}");
    assert_eq!((telegram.said_to(BO).len(), telegram.given_to(BO).len()), (6, 1));

    // Nothing more goes to a suspended account.
    telegram.fail("sendPhoto", refuse(429, "Too Many Requests", Some(20)));
    look(PICTURE).await.unwrap();
    hub.sql("UPDATE users SET suspended_at = '2026-12-24T08:00:00.000Z' WHERE id = 'bo'".into()).await;
    hub.later(20_000).await;
    assert_eq!((telegram.given_to(BO).len(), hub.news()), (1, Vec::<String>::new()));
}

#[tokio::test]
async fn files_hold_up_no_text_and_accounts_take_turns() {
    let (world, hub) = World::with_bot().await;
    let telegram = &world.telegram;
    world.pair(&hub, "anna", ANNA).await;
    world.pair(&hub, "bo", BO).await;
    // Those that lie there from before the hub started wait until somebody has the files.
    let waits = |id: i64, who: &str, chat: i64| format!("({id}, '{who}', '{chat}', '', {0}, {0}, 0, 'bbbbbbbbbbbbbbbbbbbbbbbb', 1)", NOW.0);
    let rows = [waits(101, "anna", ANNA), waits(102, "anna", ANNA), waits(103, "anna", ANNA), waits(104, "bo", BO), waits(105, "bo", BO)].join(",");
    hub.sql(format!("INSERT INTO telegram_outbox (id, user_id, chat_id, body, queued_at, due_at, sending, file, follows) VALUES {rows}")).await;
    hub.later(0).await;
    assert_eq!(telegram.asked("sendDocument"), Vec::<Value>::new());
    keeps_files(&hub);
    hub.kit.work.settled().await;
    let chats: Vec<_> = telegram.asked("sendDocument").iter().map(|asked| asked["chat_id"].as_i64().unwrap()).collect();
    assert_eq!(chats, [ANNA, BO, ANNA, BO, ANNA]);

    // Telegram takes its time with a file.
    telegram.fail("sendDocument", Trouble::Silence);
    let look = Message::new("Look").with_files(files(&[NOTES]));
    hub.kit
        .change_all({
            let channels = hub.channels.clone();
            move |everyone| channels.tell(everyone, "anna", CHAT, &look)
        })
        .await
        .unwrap();
    telegram.once(|telegram| (telegram.asked("sendDocument").len() == 6).then_some(())).await;
    let before = telegram.said_to(ANNA).len();
    let channels = hub.channels.clone();
    hub.kit.change_all(move |everyone| channels.tell(everyone, "anna", CHAT, &Message::new("Meanwhile"))).await.unwrap();
    telegram.once(|telegram| (telegram.said_to(ANNA).len() > before).then_some(())).await;
    let texts = || hub.kit.look_at_all(|everyone| Ok(everyone.db().query_one("SELECT COUNT(*) FROM telegram_outbox WHERE file IS NULL", [], |row| row.get::<_, i64>(0))?));
    while texts().await.unwrap() > 0 {
        tokio::task::yield_now().await;
    }
    hub.kit.close().await;
    drop(hub);

    // The next hub does not give it again.
    let hub = world.hub_with_bot().await;
    keeps_files(&hub);
    hub.later(0).await;
    assert_eq!(telegram.asked("sendDocument").len(), 6);
    let news = hub.news();
    assert!(news.len() == 1 && news[0].starts_with("anna: The text went to Telegram; the file notes.txt perhaps did not"), "{news:?}");
}

#[tokio::test]
async fn a_file_goes_into_the_topic_of_its_chat() {
    let world = World::new().await;
    world.telegram.with_topics(true);
    let hub = world.hub_with_bot().await;
    hub.people().await;
    world.telegram.once(|telegram| telegram.asked("getUpdates").pop()).await;
    world.pair(&hub, "bo", BO).await;
    keeps_files(&hub);
    hub.takes_presses();
    hub.has("bo", TileChat::new("ferns".to_owned().try_into().unwrap(), "Ferns", NOW)).await;
    world.presses(&hub, BO, "Yes").await;
    let ferns = hub.chat_about("bo", "ferns").await;
    let topic = hub.channels.address_of_topic(&ferns).unwrap().rsplit('/').next().unwrap().parse().unwrap();
    let look = Message::new("Look").said_in(&ferns).with_files(files(&[NOTES]));
    hub.tell("bo", CHAT, look.clone()).await.unwrap();
    assert_eq!(given(&world.telegram.given_to(BO)), [("sendDocument", "notes.txt", NOTES, Some(topic))]);

    // The topic goes between the text and the file.
    world.telegram.fail("sendDocument", Trouble::Refuse { status: 429, words: "Too Many Requests", retry_after: Some(5) });
    hub.tell("bo", CHAT, look.clone()).await.unwrap();
    world.telegram.delete_topic(topic);
    hub.later(5000).await;
    assert_eq!(given(&world.telegram.given_to(BO))[1..], [("sendDocument", "notes.txt", NOTES, None)]);

    // With the chat about the tile, the files that wait for it go.
    world.telegram.fail("sendDocument", Trouble::Refuse { status: 429, words: "Too Many Requests", retry_after: Some(5) });
    hub.tell("bo", CHAT, look).await.unwrap();
    hub.kit.change("bo", |own| Ok(own.delete::<TileChat>("ferns")?)).await.unwrap();
    hub.later(5000).await;
    assert_eq!((world.telegram.given_to(BO).len(), hub.news()), (2, Vec::<String>::new()));
}
