//! Questions in people's chats, and what a press on a button below them does.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::json;
use tilee_channels::{Answered, AskedBy, Button, Question};
use tilee_stand_ins::{Said, Trouble};

use crate::hub::{Hub, World};
use crate::telegram::{ANNA, BO};

/// Somebody who has questions by their ids, and what was pressed.
#[derive(Default)]
struct Asking {
    questions: Mutex<HashMap<String, Question>>,
    pressed: Mutex<Vec<String>>,
}

fn question(text: &str, answers: &[&str]) -> Question {
    let button = |answer: &&str| Button { label: (*answer).to_owned(), data: format!("ask:{answer}") };
    Question { text: text.to_owned(), buttons: vec![answers.iter().map(button).collect()] }
}

impl Asking {
    fn of(hub: &Hub) -> Arc<Self> {
        let this = Arc::new(Self::default());
        let (says, does, kit) = (Arc::clone(&this), Arc::clone(&this), Arc::clone(&hub.kit));
        hub.channels.asks(
            move |_, id| std::future::ready(Ok(says.questions.lock().unwrap().get(&id).cloned())),
            move |press| {
                let (this, kit) = (Arc::clone(&does), Arc::clone(&kit));
                async move {
                    let Some(answer) = press.data.strip_prefix("ask:").map(str::to_owned) else { return Ok(None) };
                    if answer == "Slowly" {
                        tokio::time::sleep(Duration::from_millis(20)).await;
                    }
                    let who = Arc::clone(&press.account);
                    let is_theirs = kit.change_all(move |everyone| Ok(press.is_theirs(everyone)?)).await?;
                    this.pressed.lock().unwrap().push(format!("{who}: {answer}{}", if is_theirs { "" } else { ", from a chat that is not theirs" }));
                    Ok(Some(Answered { said: format!("Your answer: {answer}."), now: Some(question(&format!("Bo asks: Who drives? {answer}"), &["Yes", "No"])) }))
                }
            },
        );
        this
    }

    fn has(&self, id: &str, question: Option<Question>) {
        let mut questions = self.questions.lock().unwrap();
        match question {
            Some(question) => questions.insert(id.to_owned(), question),
            None => questions.remove(id),
        };
    }

    fn pressed(&self) -> Vec<String> {
        std::mem::take(&mut *self.pressed.lock().unwrap())
    }
}

impl Hub {
    async fn puts(&self, person: &'static str, id: &'static str, by: AskedBy) -> bool {
        self.step(move |channels, everyone| Ok(channels.ask(everyone, person, id, by)?)).await.unwrap()
    }
}

fn labels(said: &Said) -> Vec<Vec<&str>> {
    said.buttons.iter().map(|row| row.iter().map(|(label, _)| &label[..]).collect()).collect()
}

#[tokio::test]
async fn a_question_goes_as_it_is_then() {
    let (world, hub) = World::with_bot().await;
    let telegram = &world.telegram;
    assert!(!hub.puts("anna", "one", AskedBy::Others).await, "she has no chat");
    world.pair(&hub, "anna", ANNA).await;
    // Until somebody has the questions, they wait, and hold up nothing else.
    assert!(hub.puts("anna", "one", AskedBy::Others).await);
    world.pair(&hub, "bo", BO).await;
    assert_eq!(telegram.said_to(ANNA).len(), 1);
    let asking = Asking::of(&hub);
    hub.kit.work.settled().await;
    assert_eq!(telegram.said_to(ANNA).len(), 1, "it is not there any more");

    asking.has("one", Some(question("Bo asks: Who drives?", &["Yes", "No"])));
    telegram.fail("sendMessage", Trouble::Refuse { status: 429, words: "Too Many Requests", retry_after: Some(5) });
    assert!(hub.puts("anna", "one", AskedBy::Others).await);
    asking.has("one", Some(question("Bo asks again: *Who* drives?", &["Yes", "No"])));
    hub.later(5000).await;
    let said = telegram.said_to(ANNA).pop().unwrap();
    assert_eq!((said.text.as_str(), labels(&said), said.request.get("entities")), ("Bo asks again: *Who* drives?", vec![vec!["Yes", "No"]], None));

    // They want no questions of others there. What their own assistant prepared comes all the same.
    assert_eq!(hub.asks("anna", "PATCH", "/api/channels/telegram", json!({ "asks": false })).await.1["telegram"]["asks"], false);
    assert!(!hub.puts("anna", "one", AskedBy::Others).await && hub.puts("anna", "one", AskedBy::TheirAssistant).await);
    assert_eq!(telegram.said_to(ANNA).len(), 3);

    // The board says nothing of one that does not go.
    telegram.fail("sendMessage", Trouble::Refuse { status: 403, words: "Forbidden: bot was blocked by the user", retry_after: None });
    assert!(hub.puts("bo", "one", AskedBy::Others).await);
    hub.sql("UPDATE channel_days SET sent = 40".into()).await;
    assert!(!hub.puts("bo", "one", AskedBy::Others).await);
    hub.sql("UPDATE channel_days SET sent = 0; UPDATE users SET suspended_at = '2026-12-24T08:00:00.000Z' WHERE id = 'bo'".into()).await;
    assert!(!hub.puts("bo", "one", AskedBy::Others).await);
    assert_eq!((telegram.said_to(BO).len(), hub.news()), (1, Vec::<String>::new()));
}

#[tokio::test]
async fn a_press_counts_for_whose_chat_it_is() {
    let (world, hub) = World::with_bot().await;
    let telegram = &world.telegram;
    world.pair(&hub, "anna", ANNA).await;
    let asking = Asking::of(&hub);
    asking.has("one", Some(question("Bo asks: Who drives?", &["Yes", "Slowly"])));
    hub.puts("anna", "one", AskedBy::Others).await;
    let said = telegram.said_to(ANNA).pop().unwrap();

    let press = telegram.press(&said, "Yes");
    assert_eq!(telegram.on_screen(press).await, "Your answer: Yes.");
    hub.kit.work.settled().await;
    let now = telegram.said_to(ANNA).pop().unwrap();
    assert_eq!((now.text.as_str(), labels(&now), now.number), ("Bo asks: Who drives? Yes", vec![vec!["Yes", "No"]], said.number));
    // The same once more: the message says it already.
    let again = telegram.press(&said, "Yes");
    telegram.on_screen(again).await;
    hub.kit.work.settled().await;
    assert_eq!((asking.pressed(), hub.log().iter().filter(|line| line.contains("press")).count()), (vec!["anna: Yes".to_owned(), "anna: Yes".into()], 0));

    // Two that come at once are answered in their order.
    telegram.press(&said, "Slowly");
    let last = telegram.press(&said, "Yes");
    telegram.on_screen(last).await;
    hub.kit.work.settled().await;
    assert_eq!((asking.pressed(), telegram.said_to(ANNA).pop().unwrap().text.as_str()), (vec!["anna: Slowly".to_owned(), "anna: Yes".into()], "Bo asks: Who drives? Yes"));

    // What is no button of a question does nothing, and neither does a press in a chat that is nobody's.
    let shown = telegram.asked("answerCallbackQuery").len();
    let mut other = said.clone();
    other.buttons = vec![vec![("Yes".into(), "something else".into())]];
    let update = telegram.press(&other, "Yes") + 1;
    world.taken(&hub, update).await;
    let update = telegram.press(&Said { chat: BO, ..said.clone() }, "Yes") + 1;
    world.taken(&hub, update).await;
    assert_eq!((asking.pressed(), telegram.asked("answerCallbackQuery").len()), (Vec::new(), shown));

    // The chat is left while a press waits behind a slow one.
    telegram.press(&said, "Slowly");
    telegram.press(&said, "Yes");
    telegram.write(ANNA, "/unpair");
    let chat = "anna: Yes, from a chat that is not theirs";
    telegram.once(|telegram| telegram.said_to(ANNA).pop().filter(|said| said.text.starts_with("Dieser Chat ist nicht mehr"))).await;
    hub.kit.work.settled().await;
    assert_eq!(asking.pressed().pop().unwrap(), chat);
}

#[tokio::test]
async fn too_many_presses_are_not_looked_at() {
    let (world, hub) = World::with_bot().await;
    world.pair(&hub, "anna", ANNA).await;
    let asking = Asking::of(&hub);
    asking.has("one", Some(question("Bo asks: Who drives?", &["Yes", "No"])));
    hub.puts("anna", "one", AskedBy::Others).await;
    let said = world.telegram.said_to(ANNA).pop().unwrap();
    for _ in 0..60 {
        world.telegram.press(&said, "Yes");
    }
    let last = world.telegram.press(&said, "No");
    assert_eq!(world.telegram.on_screen(last).await, "Zu viele auf einmal. Versuch es gleich noch einmal.");
    hub.kit.work.settled().await;
    assert_eq!((asking.pressed().len(), world.telegram.said_to(ANNA).pop().unwrap().text.as_str()), (60, "Bo asks: Who drives? Yes"));
    hub.kit.clock.move_by(60_000);
    let next = world.telegram.press(&said, "No");
    assert_eq!(world.telegram.on_screen(next).await, "Your answer: No.");
}
