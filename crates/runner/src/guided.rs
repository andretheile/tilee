//! What a person is led through at the page, step by step, while a program here waits for them: connecting a service for a
//! tile, or signing an agent in.
//!
//! The steps go to the hub one after another, in their order. What the person pastes comes back sealed for a key that is
//! made for this one time, so the hub passes on what it cannot read.

use std::time::Duration;

use serde::Serialize;
use serde_json::{Value, json};
use tilee_log::Log;
use tilee_rules::said::Sentence;
use tilee_rules::text::{trim, units};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use tokio::task::JoinHandle;
use tokio::time::timeout;

use crate::hub::{Hub, Id, Patience};
use crate::said::say;
use crate::sealed::{Key, Purpose, Sealed};
use crate::triggers::Answer;

const SENDING: Patience = Patience { least: Duration::from_secs(1), most: Duration::from_secs(30), tries: u32::MAX };
/// Nobody waits longer at the page for a step.
const GIVEN_UP: Duration = Duration::from_secs(10 * 60);
/// So many codes that cannot be read end it.
pub const TRIES: u32 = 3;
/// More than any code, or the address that a service leads back to.
const PASTED_MAX: usize = 2000;

/// One person's way through it. Its key is gone with it.
pub struct Guide {
    id: Id,
    steps: UnboundedSender<Value>,
    sending: JoinHandle<()>,
    /// What the next code is sealed for, while one is asked for.
    key: Option<Key>,
    /// What the person is told that the code is.
    label: Option<String>,
    unread: u32,
}

/// Why there is no code.
#[derive(Debug, PartialEq, Eq)]
pub enum NoCode {
    /// None was asked for, or it is there already.
    NotAsked,
    /// The person can be asked for it once more.
    Unreadable(Sentence),
    /// It was the last try.
    Over(Sentence),
}

impl Guide {
    /// `what` is it, as the hub's path and the log's events have it: `connect` or `login`.
    pub fn new(what: &'static str, id: Id, hub: Hub, log: Log) -> Self {
        let (steps, to_send) = unbounded_channel();
        let sending = tokio::spawn(send(what, id.clone(), to_send, hub, log));
        Self { id, steps, sending, key: None, label: None, unread: 0 }
    }

    /// Shows the person a step.
    pub fn show(&self, step: Value) {
        let _ = self.steps.send(step);
    }

    /// Asks the person for a code, with a label for it.
    pub fn ask(&mut self, label: Option<String>) {
        self.label = label;
        self.ask_again();
    }

    /// Asks for the same code once more.
    pub fn ask_again(&mut self) {
        // Without a key nobody can answer, and the time that is set for all of it ends it.
        self.key = Key::new().ok();
        if let Some(key) = &self.key {
            self.show(json!({ "step": "need-code", "publicKey": key.public(), "label": self.label }));
        }
    }

    /// Nothing is asked for any more.
    pub fn ask_no_more(&mut self) {
        self.key = None;
    }

    /// The line that the person pasted. Its key is used up, whatever comes of it.
    pub fn read(&mut self, sealed: &Sealed) -> Result<String, NoCode> {
        let Some(key) = self.key.take() else { return Err(NoCode::NotAsked) };
        let text = key.open(sealed, Purpose::Pasted(&self.id.to_string()));
        let line = text.as_deref().map(trim).filter(|line| !line.is_empty() && units(line) <= PASTED_MAX && !line.contains(|c: char| c.is_ascii_control()));
        line.map(str::to_owned).ok_or_else(|| {
            self.unread += 1;
            let why = say!("code.not_decrypted");
            if self.unread < TRIES { NoCode::Unreadable(why) } else { NoCode::Over(why) }
        })
    }

    /// The last step: whether it went well, and what to say of it. Resolves once the hub has it.
    pub async fn end(self, came: Answer) {
        #[derive(Serialize)]
        struct Done {
            step: &'static str,
            #[serde(flatten)]
            came: Answer,
        }
        let Self { steps, sending, .. } = self;
        let _ = steps.send(json!(Done { step: "done", came }));
        drop(steps);
        let _ = sending.await;
    }
}

async fn send(what: &'static str, id: Id, mut steps: UnboundedReceiver<Value>, hub: Hub, log: Log) {
    let path = format!("/api/workspace/{what}s/{id}/steps");
    while let Some(step) = steps.recv().await {
        let sent = SENDING
            .with(|| hub.post(&path, &step), |failure, pause| log.warn(&format!("{what}.step.retry"), &[(what, &id), ("error", failure), ("retryInMs", &pause.as_millis())]));
        match timeout(GIVEN_UP, sent).await {
            Ok(Ok(())) => {}
            Ok(Err(refused)) => log.warn(&format!("{what}.step.rejected"), &[(what, &id), ("error", &refused)]),
            Err(_) => log.warn(&format!("{what}.step.dropped"), &[(what, &id)]),
        }
    }
}

#[cfg(test)]
mod tests {
    use serde::Deserialize as _;
    use tilee_stand_ins::Reply;

    use super::*;
    use crate::sealed::PublicKey;
    use crate::sealed::tests::seal;

    #[tokio::test]
    async fn a_person_is_led_step_by_step_and_a_code_is_read_once() {
        let (web, hub) = crate::hub::tests::hub(async |_| Reply::ok("{}")).await;
        let mut guide = Guide::new("connect", Id::try_from("cn_1".to_owned()).unwrap(), hub, Log::new(Box::new(drop)));
        let sealed = |code: &str, key: &PublicKey| Sealed::deserialize(seal(code, key, "board-login-code", "cn_1")).unwrap();
        let never = sealed("4711", Key::new().unwrap().public());
        assert_eq!(guide.read(&never), Err(NoCode::NotAsked));
        guide.show(json!({ "step": "link" }));
        guide.ask(Some("The code".into()));
        let good = sealed(" 4711\n", guide.key.as_ref().unwrap().public());
        assert_eq!(guide.read(&good).as_deref(), Ok("4711"));
        assert_eq!(guide.read(&good), Err(NoCode::NotAsked));
        for (code, is_last) in [("two\nlines", false), ("", false), ("x", true)] {
            guide.ask_again();
            let sealed = if is_last { sealed(code, Key::new().unwrap().public()) } else { sealed(code, guide.key.as_ref().unwrap().public()) };
            let why = say!("code.not_decrypted");
            assert_eq!(guide.read(&sealed), Err(if is_last { NoCode::Over(why) } else { NoCode::Unreadable(why) }));
        }
        guide.end(Answer::no(say!("connect.stopped_cancelled"))).await;
        let sent: Vec<Value> = web.asked().iter().map(|asked| serde_json::from_slice(&asked.body).unwrap()).collect();
        assert!(web.asked().iter().all(|asked| asked.path == "/api/workspace/connects/cn_1/steps"));
        assert_eq!(sent.iter().map(|step| step["step"].as_str().unwrap()).collect::<Vec<_>>(), ["link", "need-code", "need-code", "need-code", "need-code", "done"]);
        assert_eq!((&sent[1]["label"], &sent[2]["label"], sent[1]["publicKey"] == sent[2]["publicKey"]), (&json!("The code"), &json!("The code"), false));
        let done = json!({ "step": "done", "ok": false, "message": "The connection was cancelled.", "messageSaid": { "code": "connect.stopped_cancelled" } });
        assert_eq!(sent[5], done);
    }
}
