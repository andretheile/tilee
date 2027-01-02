//! What becomes of the chats about tiles in Telegram when an archive is put into an account.

use serde::{Deserialize, Serialize};
use tilee_channels::TileChat;
use tilee_kit::archive::{Archive, Archived, How, With};
use tilee_kit::{Answer, Own};

use crate::hub::{NOW, World};
use crate::telegram::BO;

/// The area that has the chats: an archive brings one about the bins, in the place of all that are there.
#[derive(Default, Serialize, Deserialize)]
struct Chats {}

impl Archived for Chats {
    const FIELDS: &'static [&'static str] = &[];

    fn put_own(&self, own: &Own<'_>, _: &How) -> Answer<()> {
        for chat in own.all::<TileChat>()? {
            own.delete::<TileChat>(&chat.tile)?;
        }
        Ok(own.put(&TileChat::new("bins".to_owned().try_into().unwrap(), "Bins", NOW))?)
    }
}

#[tokio::test]
async fn the_topics_that_it_replaces_are_called_removed() {
    let world = World::new().await;
    world.telegram.with_topics(true);
    let hub = world.hub_with_bot().await;
    hub.people().await;
    hub.takes_presses();
    world.pair(&hub, "bo", BO).await;
    hub.has("bo", TileChat::new("ferns".to_owned().try_into().unwrap(), "Ferns", NOW)).await;
    hub.later(0).await;
    world.presses(&hub, BO, "Yes").await;
    let ferns = hub.chat_about("bo", "ferns").await;
    let topic = |chat: &TileChat| hub.channels.address_of_topic(chat).unwrap().rsplit('/').next().unwrap().parse::<i64>().unwrap();
    let before = topic(&ferns);

    // What waits to be said in it goes nowhere, and what is said in the chat itself still goes.
    let waits = |tile: &str, body: &str| {
        let later = NOW.0 + 1000;
        format!("INSERT INTO telegram_outbox (user_id, chat_id, body, queued_at, due_at, notify, tile) VALUES ('bo', '{BO}', '{body}', {0}, {later}, 1, {tile});", NOW.0)
    };
    hub.sql(waits("'ferns'", "Water us.") + &waits("NULL", "Good morning.")).await;
    let archive = tilee_channels::archive().and(Archive::new().with::<Chats>());
    let said = world.telegram.said_to(BO).len();
    archive.read(serde_json::Map::new()).unwrap().put(&hub.kit, How::new(&hub.kit, "bo".into(), true, With::default(), None)).await.unwrap();
    hub.later(1000).await;
    let [morning, asked] = &world.telegram.said_to(BO)[said..] else { panic!("what waited, and a question") };
    assert_eq!((morning.text.as_str(), morning.topic), ("Good morning.", None));
    assert!(asked.text.starts_with("Create a topic here for your tile chat “Bins”?"), "{asked:?}");
    assert_eq!(world.telegram.topic(before).unwrap().name, "Ferns (removed)");
    world.presses(&hub, BO, "Yes").await;
    assert_ne!(topic(&hub.chat_about("bo", "bins").await), before);
}
