//! What reaches people by mail, in Telegram and on their devices, at stand-ins for the services in between, and what waits for them.

mod archive;
mod files;
mod hub;
mod notices;
mod questions;
mod telegram;
mod waiting;

use hub::{Hub, MINUTE, World, subscription};
use serde_json::{Value, json};
use tilee_channels::{Channel, Message, TileChat, TileLine, To, WhyNot};
use tilee_kit::{Refusal, Time};
use tilee_stand_ins::Device;

const DEVICE: To<'static> = To::These(&[Channel::Device]);
const BINS: TileLine<'static> = TileLine { tile: "bins", title: "Bins", owner: None, text: "Out" };
const BOTH: To<'static> = To::These(&[Channel::Mail, Channel::Device]);

fn chat_of(tile: &str, title: &str) -> TileChat {
    TileChat::new(tile.to_owned().try_into().unwrap(), title, Time(0))
}

async fn switches(hub: &Hub, who: &str, path: &str, body: Value) -> (u16, Value) {
    hub.asks(who, "PATCH", path, body).await
}

#[tokio::test]
async fn a_person_switches_on_what_they_want() {
    let (_world, hub) = World::with_people().await;
    let (_, before) = hub.asks("anna", "GET", "/api/channels", Value::Null).await;
    let key = before["device"]["key"].as_str().unwrap().to_owned();
    assert_eq!(
        before,
        json!({
            "telegram": null,
            "mail": { "address": "Anna@example.org", "on": false, "assistant": false, "sentToday": 0 },
            "device": { "key": key, "devices": [], "assistant": false, "waits": true, "asks": true, "sentToday": 0, "max": 10 },
            "perDay": 40,
        })
    );

    let (_, on) = switches(&hub, "anna", "/api/channels/mail", json!({ "on": true })).await;
    assert_eq!(on["mail"], json!({ "address": "Anna@example.org", "on": true, "assistant": false, "sentToday": 0 }));
    let (_, on) = switches(&hub, "anna", "/api/channels/mail", json!({ "assistant": true })).await;
    assert_eq!((&on["mail"]["on"], &on["mail"]["assistant"]), (&json!(true), &json!(true)));
    let (_, off) = switches(&hub, "anna", "/api/channels/mail", json!({ "on": false })).await;
    assert_eq!(off["mail"], before["mail"]);
    assert_eq!(switches(&hub, "bo", "/api/channels/mail", json!({ "on": true })).await, (409, json!("no_address")));
    assert_eq!(switches(&hub, "bo", "/api/channels/mail", json!({ "assistant": true })).await.0, 200, "what is off stays off");
    assert_eq!(switches(&hub, "anna", "/api/channels/mail", json!({ "on": "yes" })).await, (400, json!("invalid_body")));
    assert_eq!(switches(&hub, "anna", "/api/channels/mail", json!({ "of": true })).await, (400, json!("invalid_body")));

    assert_eq!(switches(&hub, "anna", "/api/channels/device", json!({ "waits": false })).await, (409, json!("no_device")));
    let id = hub.allows("anna", &Device::new("phone")).await;
    let (_, set) = switches(&hub, "anna", "/api/channels/device", json!({ "assistant": true, "waits": false, "asks": false })).await;
    assert_eq!(
        set["device"],
        json!({
            "key": key, "devices": [{ "id": id, "label": "Safari · iPhone", "since": "2026-12-24T08:00:00.000Z" }],
            "assistant": true, "waits": false, "asks": false, "sentToday": 0, "max": 10,
        })
    );
    assert_eq!(hub.asks("bo", "DELETE", &format!("/api/channels/device/{id}"), Value::Null).await, (404, json!("unknown_device")));
    let (_, without) = hub.asks("anna", "DELETE", &format!("/api/channels/device/{id}"), Value::Null).await;
    assert_eq!(without, before, "with the last device all of it is forgotten");
    assert_eq!(hub.news(), ["anna has no phone"]);
}

#[tokio::test]
async fn a_browser_belongs_to_whoever_signed_in_on_it_last() {
    let (_world, hub) = World::with_people().await;
    let shared = Device::new("tablet");
    let id = hub.allows("anna", &shared).await;
    assert_eq!(hub.allows("anna", &shared).await, id, "allowed again it is the same");
    assert_ne!(hub.allows("bo", &shared).await, id);
    assert_eq!(hub.news(), ["anna has no phone"]);
    let (_, annas) = hub.asks("anna", "GET", "/api/channels", Value::Null).await;
    assert_eq!(annas["device"]["devices"], json!([]));

    for number in 1..10 {
        hub.allows("bo", &Device::new(&format!("n{number}"))).await;
    }
    let asks = async |body| hub.asks("bo", "POST", "/api/channels/device", body).await;
    assert_eq!(asks(subscription(&Device::new("one more"))).await, (409, json!("too_many_devices")));
    let mut elsewhere = subscription(&shared);
    elsewhere["endpoint"] = json!("https://push.example.org/1");
    assert_eq!(asks(elsewhere).await, (400, json!("not_push_service")));
    let mut broken = subscription(&shared);
    broken["keys"]["auth"] = json!("AAAA");
    assert_eq!(asks(broken).await, (400, json!("bad_keys")));
}

#[tokio::test]
async fn a_message_reads_well_on_each_way() {
    let (world, hub) = World::with_people().await;
    let (phone, laptop) = (Device::new("phone"), Device::new("laptop"));
    hub.allows("anna", &phone).await;
    hub.allows("anna", &laptop).await;
    switches(&hub, "anna", "/api/channels/mail", json!({ "on": true })).await;
    hub.channels.titles(async |account, tile, _| {
        let title = match tile.as_deref() {
            Some("plants") => "Pflanzen",
            None if &*account == "bo" => "Bos Brett",
            _ => return Ok(None),
        };
        Ok(Some(title.to_owned()))
    });

    let went = hub.tell("anna", BOTH, Message::new("The **ferns** need [water](https://example.org).\n\nAll of them.").about("Gießen").of_tile("plants")).await.unwrap();
    assert_eq!(json!(went), json!([{ "channel": "mail", "sent": true }, { "channel": "device", "sent": true }]));
    let [mail] = &world.relay.mails()[..] else { panic!("one mail") };
    assert!(mail.text.contains("The ferns need water (https://example.org).") && mail.text.contains("All of them."), "{}", mail.text);
    let shown = ["Pflanzen", "The ferns need water (https://example.org).", "/widget/plants", "0"].map(String::from);
    assert_eq!([world.shown_on(&phone), world.shown_on(&laptop)], [vec![shown.clone()], vec![shown]]);

    // The routine's name where there is no tile, the title of the chat it was said in, the board's name.
    hub.tell("anna", DEVICE, Message::new("One").about("Gießen").of_tile("gone")).await.unwrap();
    hub.tell("anna", DEVICE, Message::new("Two").said_in(&chat_of("todo", "Zu tun"))).await.unwrap();
    hub.tell("anna", DEVICE, Message::new("Three")).await.unwrap();
    let on_phone: Vec<_> = world.shown_on(&phone)[1..].iter().map(|[title, body, opens, _]| format!("{title}: {body} {opens}")).collect();
    assert_eq!(on_phone, ["Gießen: One /widget/gone", "Zu tun: Two /widget/todo", "Mein Board: Three /"]);
    let bos = Device::new("bos");
    hub.allows("bo", &bos).await;
    hub.tell("bo", DEVICE, Message::new("Four")).await.unwrap();
    assert_eq!(world.shown_on(&bos)[0][0], "Bos Brett");

    // A tile's line for today is not told on the board when it does not go.
    let line = |who: &'static str| {
        hub.step(move |channels, everyone| Ok(channels.show_line(everyone, who, &TileLine { tile: "@bo/bins", title: "Bins", owner: Some("Bo"), text: "Out today" })?))
    };
    assert_eq!([line("anna").await.unwrap(), line("bo").await.unwrap()], [true, true]);
    assert_eq!(world.shown_on(&phone).pop().unwrap(), ["Bins von Bo", "Out today", "/shared/bo/bins", "0"].map(String::from));
    assert_eq!(hub.news(), Vec::<String>::new());
}

#[tokio::test]
async fn an_assistant_writes_only_where_it_may() {
    let (world, hub) = World::with_people().await;
    let phone = Device::new("phone");
    hub.allows("anna", &phone).await;
    switches(&hub, "anna", "/api/channels/mail", json!({ "on": true })).await;
    let tells = |text: String| hub.tell("anna", To::WhereverAssistantMay, Message::new(text));
    assert_eq!(tells("Hi".into()).await.as_ref().map_err(Refusal::code), Err("no_channel"));
    switches(&hub, "anna", "/api/channels/device", json!({ "assistant": true })).await;
    let went = tells("ä".repeat(5000)).await.unwrap();
    assert_eq!(json!(went), json!([{ "channel": "device", "sent": true }]));
    assert_eq!((went[0].text.chars().count(), went[0].text.ends_with("ä\n\n[…] Der Rest steht auf dem Board.")), (4000, true));
    assert_eq!((world.relay.mails().len(), world.shown_on(&phone).len()), (0, 1));

    // A channel that the person does not have is no news to them.
    assert_eq!(json!(hub.tell("bo", BOTH, Message::new("Hi")).await.unwrap())[1], json!({ "channel": "device", "sent": false, "reason": "not_available" }));
    hub.sql("UPDATE users SET suspended_at = '2026-01-01T00:00:00.000Z' WHERE id = 'anna'".into()).await;
    assert_eq!(tells("Hi".into()).await.unwrap()[0].why_not, Some(WhyNot::NotAvailable));
    assert!(!hub.step(|channels, everyone| Ok(channels.show_line(everyone, "anna", &BINS)?)).await.unwrap());
    assert_eq!((world.shown_on(&phone).len(), hub.news()), (1, vec![]));
}

#[tokio::test]
async fn forty_go_there_a_day_by_the_persons_clock() {
    let (world, hub) = World::with_people().await;
    let phone = Device::new("phone");
    hub.allows("anna", &phone).await;
    switches(&hub, "anna", "/api/channels/mail", json!({ "on": true })).await;
    // Eight in the morning in London is five to midnight on the Chatham Islands, near enough.
    hub.sql(
        "UPDATE users SET timezone = 'Pacific/Chatham' WHERE id = 'anna'; INSERT INTO channel_days VALUES ('anna', 'device', '2026-12-24', 39), ('anna', 'mail', '2026-12-24', 40)"
            .into(),
    )
    .await;
    let tell = || hub.tell("anna", BOTH, Message::new("Hi").by_run("r1").said_in(&chat_of("todo", "Todo")));
    let why_not = |went: Vec<tilee_channels::Went>| went.into_iter().map(|went| went.why_not).collect::<Vec<_>>();
    assert_eq!(why_not(tell().await.unwrap()), [Some(WhyNot::DailyLimit), None]);
    assert_eq!(why_not(tell().await.unwrap()), [Some(WhyNot::DailyLimit); 2]);
    assert_eq!(
        hub.news(),
        [
            "anna in the chat of todo: Not sent by mail: 40 mails went out today, the most a day. It stays here on the board.",
            "anna in the chat of todo: Not sent by mail: 40 mails went out today, the most a day. It stays here on the board.",
            "anna in the chat of todo: Not sent to your devices: 40 notifications went there today, the most a day. It stays here on the board.",
        ]
    );
    hub.kit.clock.move_by(150 * MINUTE);
    assert_eq!(why_not(tell().await.unwrap()), [None, None]);
    let (_, state) = hub.asks("anna", "GET", "/api/channels", Value::Null).await;
    assert_eq!((&state["mail"]["sentToday"], &state["device"]["sentToday"]), (&json!(1), &json!(1)));

    // Without an address the mail has nowhere to go, and with the relay away it does not go now.
    hub.news();
    hub.sql("DELETE FROM account_addresses".into()).await;
    assert_eq!(why_not(tell().await.unwrap())[0], Some(WhyNot::NoAddress));
    assert_eq!(hub.news(), ["anna in the chat of todo: Not sent by mail: your account has no confirmed address. It stays here on the board."]);
    assert_eq!(world.relay.mails().len(), 1);
}

#[tokio::test]
async fn a_push_service_that_is_away_is_tried_again() {
    let (world, hub) = World::with_people().await;
    let (phone, laptop) = (Device::new("phone"), Device::new("laptop"));
    hub.allows("anna", &phone).await;
    hub.allows("anna", &laptop).await;
    world.push.answer(&phone, 503, None);
    hub.tell("anna", DEVICE, Message::new("Hi").said_in(&chat_of("todo", "Todo"))).await.unwrap();
    assert_eq!((world.shown_on(&phone).len(), world.shown_on(&laptop).len()), (1, 1), "one device does not hold up the other");
    for (later, tries) in [(9_000, 1), (1_000, 2), (49_000, 2), (1_000, 3), (239_000, 3), (1_000, 4), (60 * MINUTE, 4)] {
        hub.later(later).await;
        assert_eq!(world.shown_on(&phone).len(), tries);
    }
    assert_eq!(hub.news(), ["anna in the chat of todo: Not sent to a device of yours: its push service could not be reached for too long. It stays here on the board."]);

    // It says itself when to come again. What nobody can be told within an hour is dropped.
    world.push.answer(&phone, 429, Some(1800));
    hub.tell("anna", DEVICE, Message::new("Hi")).await.unwrap();
    hub.later(29 * MINUTE).await;
    assert_eq!(world.shown_on(&phone).len(), 5);
    hub.later(MINUTE).await;
    assert_eq!(world.shown_on(&phone).len(), 6);
    hub.later(30 * MINUTE).await;
    assert_eq!((world.shown_on(&phone).len(), hub.news().len()), (6, 1));

    world.push.answer(&phone, 400, None);
    hub.tell("anna", DEVICE, Message::new("Hi")).await.unwrap();
    assert_eq!(hub.news(), ["anna: Not sent to a device of yours: its push service refused it. It stays here on the board."]);
    let line = hub.step(|channels, everyone| Ok(channels.show_line(everyone, "anna", &BINS)?));
    assert!(line.await.unwrap());
    assert_eq!(hub.news(), Vec::<String>::new());

    // Nobody has it any more.
    world.push.answer(&phone, 410, None);
    hub.tell("anna", DEVICE, Message::new("Hi")).await.unwrap();
    assert_eq!(
        hub.news(),
        [
            "anna: A device of yours (Safari · iPhone) takes no more notifications from your board, so it was taken off the list. Allow it again in Settings, Notifications, if you want them there."
        ]
    );
    let (_, state) = hub.asks("anna", "GET", "/api/channels", Value::Null).await;
    assert_eq!(state["device"]["devices"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn what_waits_outlives_the_hub_and_nothing_goes_twice() {
    let (world, hub) = World::with_people().await;
    let phone = Device::new("phone");
    let id = hub.allows("anna", &phone).await;
    hub.kit.work.end().await;
    let said = json!({ "kind": "tell", "title": null, "widget": null, "body": "Hi", "navigate": "/", "conversation": "assistant" });
    hub.kit
        .change_all(move |everyone| {
            let mut waits =
                everyone.db().prepare("INSERT INTO device_outbox (user_id, device, topic, body, queued_at, due_at, sending) VALUES ('anna', ?, 'topic', ?, ?, ?, ?)")?;
            for sending in [1, 0] {
                waits.execute((&id, said.to_string(), hub::NOW.0, hub::NOW.0, sending))?;
            }
            Ok(())
        })
        .await
        .unwrap();
    let hub = world.hub(&[]).await;
    assert_eq!(world.shown_on(&phone).len(), 1);
    assert_eq!(hub.log().iter().filter(|line| line.starts_with("device.")).collect::<Vec<_>>(), ["device.send-unknown account=@anna then=\"not sent again\""]);
    let left = hub.step(|_, everyone| Ok(everyone.db().query_one("SELECT COUNT(*) FROM device_outbox", [], |row| row.get::<_, i64>(0))?));
    assert_eq!(left.await.unwrap(), 0);
}

#[tokio::test]
async fn a_server_has_what_its_operator_set_up() {
    let world = World::with_people().await.0;
    let hub = world.hub(&[("DEVICE_NOTIFICATIONS", "off"), ("SMTP_HOST", ""), ("SMTP_PORT", ""), ("SMTP_USER", ""), ("SMTP_PASSWORD_FILE", ""), ("MAIL_FROM", "")]).await;
    assert_eq!(hub.asks("anna", "GET", "/api/channels", Value::Null).await.1, json!({ "telegram": null, "mail": null, "device": null, "perDay": 40 }));
    assert_eq!(switches(&hub, "anna", "/api/channels/mail", json!({ "on": true })).await, (404, json!("channel_not_set_up")));
    assert_eq!(hub.asks("anna", "POST", "/api/channels/device", subscription(&Device::new("phone"))).await.0, 404);
    let hub = world.hub(&[("PUBLIC_ORIGIN", "http://board.example.org")]).await;
    assert!(!hub.step(|channels, everyone| Ok(channels.reaches_phone(everyone, "anna")?)).await.unwrap());
}
