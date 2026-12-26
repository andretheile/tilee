//! What the hub hears of a run while it goes, and how it ended.
//!
//! It hears the first word at once, and then several at a time. The values of secrets are taken out of everything. One may
//! be spread over several pieces of what the agent says, so the end of a text that may be the beginning of a value waits for
//! what comes next. A run that does the same for long says so again: the hub takes one that is silent for gone.

use std::time::Duration;

use serde::Serialize;
use serde_json::json;
use tilee_log::Log;
use tilee_rules::agents::RunError;
use tilee_rules::internet::Level;
use tilee_rules::said::{Said, SaidValue, Sentence};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use tokio::time::{Instant, sleep_until, timeout};

use crate::hub::{Hub, HubFailure, Id, Patience};
use crate::said::say;
use crate::secrets::{Secrets, Values};

/// The time between two times that it says something.
const BETWEEN: Duration = Duration::from_millis(300);
/// After so long without a word it says again what it does.
const SILENCE: Duration = Duration::from_secs(60);
/// The hub takes a thousand at once.
const AT_ONCE: usize = 500;
const AGAIN: Patience = Patience { least: Duration::from_secs(1), most: Duration::from_secs(30), ..Patience::ENDLESS };

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "lowercase", rename_all_fields = "camelCase")]
pub enum Told {
    /// How much of the internet it has.
    Start {
        internet: Internet,
        #[serde(skip_serializing_if = "Option::is_none")]
        note_said: Option<Said>,
    },
    /// More of what it says.
    Text {
        text: String,
    },
    /// What it does now.
    Activity {
        label: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        label_said: Option<Said>,
    },
    End(Box<End>),
}

#[derive(Clone, Serialize)]
pub struct Internet {
    pub asked: Level,
    pub given: Level,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// How a run ended.
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct End {
    pub ok: bool,
    /// Its answer, or all that it said.
    pub text: String,
    pub error: Option<RunError>,
    #[serde(flatten)]
    pub left: Left,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_tokens: Option<u64>,
    #[serde(rename = "effortIgnored", skip_serializing_if = "std::ops::Not::not")]
    pub is_effort_ignored: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_as: Option<String>,
}

/// What a run left in the repository.
#[derive(Clone, Default, Serialize)]
pub struct Left {
    /// Of the board, if that is another commit now.
    pub commit: Option<String>,
    #[serde(flatten)]
    pub built: Built,
    #[serde(flatten)]
    pub put_back: PutBack,
}

/// The names of the tiles, of the prepared copies, of the tiles that it merges with a newer version, of the tiles' playbooks
/// and of the looks that the builder changed.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Built {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub widgets: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub offers: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub updates: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub playbooks: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub looks: Vec<String>,
}

/// The files that the assistant changed and that were put back; those of them that were new are in a folder of their own.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct PutBack {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub reverted: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stray: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub moved: Vec<String>,
}

impl End {
    pub fn failed(why: RunError) -> Self {
        Self { error: Some(why), ..Self::default() }
    }
}

impl Told {
    pub fn does(Sentence { text, said }: Sentence) -> Self {
        Self::Activity { label: text, label_said: said }
    }

    fn without(self, values: &Values<String>) -> Self {
        match self {
            // The runner's own words.
            start @ Self::Start { .. } => start,
            Self::Text { text } => Self::Text { text: values.taken_out_of(&text) },
            Self::Activity { label, label_said } => Self::Activity { label: values.taken_out_of(&label), label_said: label_said.map(|said| said_without(said, values)) },
            Self::End(mut end) => {
                end.text = values.taken_out_of_end(&end.text);
                if let Some(error) = &mut end.error {
                    error.message = values.taken_out_of(&error.message);
                    error.message_said = error.message_said.take().map(|said| said_without(said, values));
                }
                Self::End(end)
            }
        }
    }
}

fn said_without(Said { code, values: parts }: Said, values: &Values<String>) -> Said {
    let without = |part| match part {
        SaidValue::Text(text) => SaidValue::Text(values.taken_out_of(&text)),
        SaidValue::Said(said) => SaidValue::Said(said_without(said, values)),
        number @ SaidValue::Number(_) => number,
    };
    Said { code, values: parts.into_iter().map(|(name, part)| (name, without(part))).collect() }
}

/// Tells the hub of one run, and the log when what of it happened.
pub struct Telling {
    hub: UnboundedSender<Told>,
    /// None of a run that the hub is not to hear of.
    log: Option<Times>,
}

/// Writes how long after the hub had asked for a run something of it happened.
#[derive(Clone)]
struct Times {
    run: Id,
    asked: Instant,
    log: Log,
}

impl Times {
    fn now(&self, event: &str) {
        self.log.info(event, &[("run", &self.run), ("ms", &self.asked.elapsed().as_millis())]);
    }
}

impl Telling {
    /// The second is what sends, until the end was told or nobody can tell anything any more.
    pub fn of(run: &Id, asked: Instant, hub: Hub, secrets: Secrets, log: Log) -> (Self, impl Future<Output = ()> + Send + use<>) {
        let (tell, told) = unbounded_channel();
        let times = Times { run: run.clone(), asked, log };
        let sending = Sending { path: format!("/api/workspace/runs/{run}/events"), hub, secrets, times: times.clone(), held: String::new() };
        (Self { hub: tell, log: Some(times) }, sending.send(told))
    }

    /// Of a run that the hub is not to hear of.
    pub fn nobody() -> Self {
        Self { hub: unbounded_channel().0, log: None }
    }

    pub fn tell(&self, told: Told) {
        let _ = self.hub.send(told);
    }

    /// Something of the run happens now, which nobody but the log hears.
    pub fn notes(&self, event: &str) {
        if let Some(times) = &self.log {
            times.now(event);
        }
    }
}

struct Sending {
    path: String,
    hub: Hub,
    secrets: Secrets,
    times: Times,
    /// The end of what the agent said, which may be the beginning of a value.
    held: String,
}

impl Sending {
    async fn send(mut self, mut told: UnboundedReceiver<Told>) {
        let mut does = Told::does(say!("activity.working"));
        let mut next = Instant::now();
        let mut is_first = true;
        loop {
            let mut some = match timeout(SILENCE, told.recv()).await {
                Ok(Some(first)) => vec![first],
                Ok(None) => return,
                Err(_) => vec![does.clone()],
            };
            sleep_until(next).await;
            next = Instant::now() + BETWEEN;
            while let Ok(more) = told.try_recv() {
                some.push(more);
            }
            if let Some(last) = some.iter().rfind(|told| matches!(told, Told::Activity { .. })) {
                does = last.clone();
            }
            let is_over = matches!(some.last(), Some(Told::End(_)));
            for events in self.batch(some).chunks(AT_ONCE) {
                self.post(events).await;
                if std::mem::take(&mut is_first) {
                    self.times.now("run.first-sent");
                }
            }
            if is_over {
                return;
            }
        }
    }

    /// What of it goes to the hub now: pieces of a text that follow one another as one, and nothing with a secret in it.
    fn batch(&mut self, some: Vec<Told>) -> Vec<Told> {
        let values = self.secrets.values_in_speech();
        let mut batch = Vec::new();
        for told in some {
            if let Told::Text { text } = told {
                self.held.push_str(&text);
                continue;
            }
            if !self.held.is_empty() {
                batch.push(Told::Text { text: values.taken_out_of_end(&std::mem::take(&mut self.held)) });
            }
            batch.push(told.without(&values));
        }
        let whole = self.held.len() - values.begun_at_end(&self.held);
        if whole > 0 {
            batch.push(Told::Text { text: self.held.drain(..whole).collect() }.without(&values));
        }
        batch
    }

    async fn post(&self, events: &[Told]) {
        let body = json!({ "events": events });
        let Times { run, log, .. } = &self.times;
        let again = |failure: &HubFailure, pause: Duration| log.warn("run.events.retry", &[("run", run), ("error", failure), ("retryInMs", &pause.as_millis())]);
        if let Err(refused) = AGAIN.with(|| self.hub.post(&self.path, &body), again).await {
            log.warn("run.events.dropped", &[("run", run), ("error", &refused)]);
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::Value;
    use tilee_rules::agents::ErrorKind;
    use tilee_stand_ins::Reply;

    use super::*;

    fn text(text: &str) -> Told {
        Told::Text { text: text.to_owned() }
    }

    #[tokio::test]
    async fn the_hub_hears_everything_but_the_values_of_secrets() {
        let (web, hub) = crate::hub::tests::hub(async |_| Reply::ok("{}")).await;
        let folder = tempfile::tempdir().unwrap();
        let secrets = crate::secrets::tests::secrets(folder.path());
        crate::secrets::tests::set(&secrets, "KEY", "one-two-three");
        let run = Id::try_from("r1".to_owned()).unwrap();
        let (telling, sending) = Telling::of(&run, Instant::now(), hub, secrets, Log::new(Box::new(drop)));
        let sending = tokio::spawn(sending);
        for piece in ["It is one-", "two-", "th", "ree, and one", " more. on"] {
            telling.tell(text(piece));
            tokio::time::sleep(BETWEEN + Duration::from_millis(50)).await;
        }
        telling.tell(Told::does(say!("activity.running", command = "echo one-two-three")));
        telling.tell(text("Done "));
        telling.tell(text("one-tw"));
        let why = RunError::new(ErrorKind::Crash, say!("run.memory_not_kept", error = "one-two-three"));
        telling.tell(Told::End(Box::new(End { text: "It is one-two-three".into(), left: Left { commit: Some("c".into()), ..Left::default() }, ..End::failed(why) })));
        sending.await.unwrap();
        let events: Vec<Value> = web.asked().iter().flat_map(|asked| serde_json::from_slice::<Value>(&asked.body).unwrap()["events"].as_array().unwrap().clone()).collect();
        let said: String = events.iter().filter_map(|event| event["text"].as_str().filter(|_| event["type"] == "text")).collect();
        assert_eq!(said, "It is [secret KEY], and one more. onDone [secret KEY]");
        assert!(!web.asked().iter().any(|asked| String::from_utf8_lossy(&asked.body).contains("one-two-three")));
        assert_eq!(events[0], json!({ "type": "text", "text": "It is " }));
        let does = events.iter().find(|event| event["type"] == "activity").unwrap();
        assert_eq!(does["labelSaid"]["values"]["command"], "echo [secret KEY]");
        let end = events.last().unwrap();
        assert_eq!((&end["ok"], &end["text"], &end["commit"], &end["error"]["kind"]), (&json!(false), &json!("It is [secret KEY]"), &json!("c"), &json!("crash")));
        assert_eq!(end.as_object().unwrap().keys().collect::<Vec<_>>(), ["type", "ok", "text", "error", "commit"]);
        assert_eq!(web.asked()[0].path, "/api/workspace/runs/r1/events");
    }

    #[tokio::test]
    async fn a_run_that_is_silent_says_again_what_it_does() {
        let (web, hub) = crate::hub::tests::hub(async |_| Reply::ok("{}")).await;
        let folder = tempfile::tempdir().unwrap();
        let (telling, sending) = Telling::of(&Id::try_from("r1".to_owned()).unwrap(), Instant::now(), hub, crate::secrets::tests::secrets(folder.path()), Log::new(Box::new(drop)));
        let sending = tokio::spawn(sending);
        for expected in 1..=2 {
            // It waits already.
            tokio::time::sleep(BETWEEN).await;
            tokio::time::pause();
            tokio::time::advance(SILENCE + BETWEEN).await;
            tokio::time::resume();
            while web.asked().len() < expected {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        }
        assert!(web.asked().iter().all(|asked| String::from_utf8_lossy(&asked.body).contains("activity.working")));
        drop(telling);
        sending.await.unwrap();
    }
}
