//! What is on people's phones: their chats with the server's bot.

use std::collections::HashMap;
use std::fs;
use std::sync::Mutex;

use tempfile::TempDir;
use tilee_channels::AskedBy;
use tilee_stand_ins::{Said, TelegramStandIn};

use crate::hub::Hub;

const CHATS: [(&str, i64); 4] = [("anna", 2001), ("ben", 2002), ("carl", 2003), ("dora", 2004)];

pub struct Phones {
    telegram: TelegramStandIn,
    /// How much of each chat was looked at.
    seen: Mutex<HashMap<i64, usize>>,
    /// Where the bot's token is, which is read for every request.
    _folder: TempDir,
}

/// What came of a press: the word on the screen, and what the message says then, with its buttons.
pub type Pressed = (String, String, Vec<Vec<String>>);

impl Hub {
    /// The hub of [`Hub::empty`], and all four have a chat with its bot.
    pub async fn with_phones() -> Self {
        let telegram = TelegramStandIn::start().await;
        let folder = tempfile::tempdir().unwrap();
        let token = folder.path().join("token");
        fs::write(&token, telegram.token()).unwrap();
        let mut hub = Self::set(&[("TELEGRAM_TOKEN_FILE", token.to_str().unwrap()), ("TELEGRAM_API_URL", &telegram.url())]).await;
        let links = CHATS.map(|(who, chat)| format!("('{who}', 'telegram', '{chat}', '2026-01-01T00:00:00.000Z')")).join(",");
        hub.sql(&format!("INSERT INTO channel_links (user_id, channel, chat_id, since) VALUES {links}")).await;
        hub.phones = Some(Phones { telegram, seen: Mutex::default(), _folder: folder });
        hub
    }

    fn phone(&self) -> &Phones {
        self.phones.as_ref().expect("the hub was made with phones")
    }

    /// What came to people's phones since this was asked last: `ben is asked as_…`, `anna: Tile "Rides": …`.
    pub fn phones(&self) -> Vec<String> {
        let Phones { telegram, seen, .. } = self.phone();
        let mut all = Vec::new();
        for (who, chat) in CHATS {
            let said = telegram.said_to(chat);
            let from = seen.lock().unwrap().insert(chat, said.len()).unwrap_or_default();
            all.extend(said[from..].iter().map(|said| match said.buttons.first() {
                Some(row) => format!("{who} is asked {}", row[0].1.split(':').nth(1).unwrap()),
                None => format!("{who}: {}", said.text),
            }));
        }
        all
    }

    /// The last thing in somebody's chat.
    pub fn message(&self, who: &str) -> Said {
        self.phone().telegram.said_to(chat_of(who)).pop().expect("there is something in the chat")
    }

    /// Somebody presses a button of the last message in their chat that carries this.
    pub async fn press(&self, who: &str, data: &str) -> Pressed {
        let press = self.send_press(who, data);
        let word = self.phone().telegram.on_screen(press).await;
        self.settles().await;
        let now = self.message(who);
        (word, now.text.clone(), labels(&now))
    }

    /// The same without waiting for what comes of it. Whoever does so can send anything.
    pub fn send_press(&self, who: &str, data: &str) -> i64 {
        let said = Said { buttons: vec![vec![("this".to_owned(), data.to_owned())]], ..self.message(who) };
        self.phone().telegram.press(&said, "this")
    }

    /// How many presses were answered.
    pub fn answered(&self) -> usize {
        self.phone().telegram.asked("answerCallbackQuery").len()
    }

    /// A question that was prepared for somebody goes to their chat.
    pub async fn puts(&self, who: &'static str, question: &str) -> bool {
        let (channels, question) = (self.channels.clone(), question.to_owned());
        let goes = self.kit.change_all(move |everyone| Ok(channels.ask(everyone, who, &question, AskedBy::TheirAssistant)?)).await.unwrap();
        self.settles().await;
        goes
    }
}

pub fn labels(said: &Said) -> Vec<Vec<String>> {
    said.buttons.iter().map(|row| row.iter().map(|(label, _)| label.clone()).collect()).collect()
}

fn chat_of(who: &str) -> i64 {
    CHATS.into_iter().find(|(name, _)| *name == who).unwrap().1
}
