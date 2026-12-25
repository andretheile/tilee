//! What a runner is asked, and what comes back.

use std::time::Duration;

use axum::http::StatusCode;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tilee_kit::live::Event;
use tilee_kit::{Going, Refusal, Work};
use tilee_rules::names::TileName;
use tilee_rules::said::{Said, Sentence};
use tilee_rules::{say, text};
use tokio::sync::oneshot;

use crate::Why;

/// Something for a runner, of a kind that it knows (`refresh`), with what goes with it (`widget`).
///
/// It may carry what the hub must not keep: a prompt, a run's token, a code that is encrypted for the runner. It goes out
/// once and is forgotten, unless it [only asks](Self::only_asks).
///
/// ```
/// use serde_json::json;
/// use tilee_workspaces::Trigger;
///
/// let refresh = Trigger::new("refresh").with("widget", "mail").for_pages(json!({ "widget": "mail" }));
/// ```
#[derive(Clone)]
pub struct Trigger {
    pub(crate) kind: &'static str,
    pub(crate) known_as: Option<String>,
    carries: Map<String, Value>,
    pub(crate) pages: Option<Map<String, Value>>,
    pub(crate) only_asks: bool,
    pub(crate) within: Option<Duration>,
    pub(crate) wakes: Option<Why>,
}

impl Trigger {
    #[must_use]
    pub fn new(kind: &'static str) -> Self {
        Self { kind, known_as: None, carries: Map::new(), pages: None, only_asks: false, within: None, wakes: None }
    }

    /// What the runner is asked to do.
    #[must_use]
    pub fn kind(&self) -> &'static str {
        self.kind
    }

    /// Adds something it carries. `what` is something that can always be written as JSON.
    #[must_use]
    pub fn with(mut self, name: &str, what: impl Serialize) -> Self {
        self.carries.insert(name.to_owned(), json!(what));
        self
    }

    /// The account's pages hear how it went, as the event `trigger`. `names` is what it is about, for the page to know what
    /// it hears of: `{"widget":"mail"}`.
    #[must_use]
    pub fn for_pages(self, names: Value) -> Self {
        Self { pages: Some(if let Value::Object(names) = names { names } else { Map::new() }), ..self }
    }

    /// It goes out under this id, as whoever waits for the outcome was told it before. Otherwise it gets one as it goes out.
    #[must_use]
    pub fn known_as(self, id: &str) -> Self {
        Self { known_as: Some(id.to_owned()), ..self }
    }

    /// It is a question alone and changes nothing where it is answered. So when the runner connects anew before it answered,
    /// it is asked again: what went out on the old line may never have arrived.
    #[must_use]
    pub fn only_asks(self) -> Self {
        Self { only_asks: true, ..self }
    }

    /// How long its answer is waited for: otherwise a minute for how something went, and 20 seconds for an answer of its own
    /// form.
    #[must_use]
    pub fn within(self, wait: Duration) -> Self {
        Self { within: Some(wait), ..self }
    }

    /// A workspace that sleeps is woken for it. Otherwise it is one that is not there.
    #[must_use]
    pub fn wakes(self, why: Why) -> Self {
        Self { wakes: Some(why), ..self }
    }

    /// Whether it carries an id of its own, which is that of what it is about (`job-stop`).
    pub(crate) fn names_itself(&self) -> bool {
        self.carries.contains_key("id")
    }

    /// As it goes out. `id` is there when it has none of its own.
    pub(crate) fn event(&self, id: Option<&str>) -> Event {
        #[derive(Serialize)]
        struct Out<'a> {
            #[serde(skip_serializing_if = "Option::is_none")]
            id: Option<&'a str>,
            #[serde(rename = "type")]
            kind: &'a str,
            #[serde(flatten)]
            carries: &'a Map<String, Value>,
        }
        Event::new("trigger", &Out { id, kind: self.kind, carries: &self.carries })
    }
}

/// Something that was asked of a runner. How it went is heard by the pages also when nobody waits for it here.
pub struct Asked {
    pub id: String,
    /// What follows from it goes on from the moment when it was said.
    pub(crate) outcome: oneshot::Receiver<(Outcome, Going)>,
    pub(crate) work: Work,
}

impl Asked {
    /// Waits until the runner says how it went, or did not in time.
    pub async fn outcome(self) -> Outcome {
        self.outcome.await.map_or_else(|_| Outcome::without(Sentence::plain("The hub is shutting down.")), |(outcome, _)| outcome)
    }

    /// Does something once the runner said how it went, or did not in time. The wait until then is not something that goes
    /// on ([`Work::settled`]).
    pub fn then<F: Future<Output = ()> + Send>(self, what: impl FnOnce(Outcome) -> F + Send + 'static) {
        let Self { outcome, work, .. } = self;
        work.stay(async move {
            if let Ok((outcome, _going)) = outcome.await {
                what(outcome).await;
            }
        });
    }
}

/// How something went that a runner was asked.
#[derive(Clone, Debug, PartialEq)]
pub struct Outcome {
    pub ok: bool,
    /// What the runner says about it. It is not trusted, and so this has at most 2000 characters, all of which show.
    pub message: Sentence,
    /// The runner said nothing in time.
    pub timed_out: bool,
    more: Map<String, Value>,
}

const MESSAGE: usize = 2000;

/// How the runner says it.
#[derive(Deserialize)]
pub(crate) struct Report {
    ok: bool,
    #[serde(default)]
    message: String,
    #[serde(default, rename = "messageSaid")]
    said: Value,
    #[serde(flatten)]
    more: Map<String, Value>,
}

impl Outcome {
    /// Something else that the answer to this kind has, such as the name of a new tile (`widget`); `None` when it is not
    /// there or not of this form.
    #[must_use]
    pub fn said<T: DeserializeOwned>(&self, name: &str) -> Option<T> {
        T::deserialize(self.more.get(name)?).ok()
    }

    /// The runner said nothing within this time.
    pub(crate) fn late(waited: Duration) -> Self {
        // To the nearest second.
        let seconds = (waited + Duration::from_millis(500)).as_secs();
        Self { timed_out: true, ..Self::without(say!("trigger.timeout", n = seconds)) }
    }

    pub(crate) fn without(message: Sentence) -> Self {
        Self { ok: false, message, timed_out: false, more: Map::new() }
    }

    /// As the account's pages hear it.
    pub(crate) fn event(&self, id: &str, kind: &str, mut names: Map<String, Value>) -> Event {
        // The name that a new tile got.
        if !names.contains_key("widget")
            && let Some(tile) = self.said::<TileName>("widget")
        {
            names.insert("widget".to_owned(), json!(tile));
        }
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Heard<'a> {
            id: &'a str,
            #[serde(rename = "type")]
            kind: &'a str,
            ok: bool,
            message: &'a str,
            #[serde(skip_serializing_if = "Option::is_none")]
            message_said: &'a Option<Said>,
            #[serde(flatten)]
            names: Map<String, Value>,
        }
        Event::new("trigger", &Heard { id, kind, ok: self.ok, message: &self.message.text, message_said: &self.message.said, names })
    }
}

impl From<Report> for Outcome {
    fn from(Report { ok, message, said, more }: Report) -> Self {
        // A message that was cut is not what its code says.
        let said = if text::units(&message) < MESSAGE { Said::from_outside(&said) } else { None };
        let mut shown = String::with_capacity(message.len());
        for c in text::first_units(&message, MESSAGE).chars() {
            if text::is_hidden(c) { shown.extend(std::iter::repeat_n(' ', c.len_utf16())) } else { shown.push(c) }
        }
        Self { ok, message: Sentence { text: shown, said }, timed_out: false, more }
    }
}

/// Why there is no answer to a question.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum Unanswered {
    #[error("the workspace is not connected, or left before it answered")]
    Away,
    #[error("the workspace did not answer in time")]
    TooSlow,
    #[error("the workspace answered in a way the board does not take")]
    Unreadable,
    #[error("the workspace's answer was too large")]
    TooLarge,
}

/// What a page is told that asked for it, where it does not say something else itself.
impl From<Unanswered> for Refusal {
    fn from(why: Unanswered) -> Self {
        match why {
            Unanswered::Away => Self::workspace_offline(),
            Unanswered::TooSlow => Self::new(StatusCode::GATEWAY_TIMEOUT, "no_answer", "the workspace did not answer in time"),
            Unanswered::Unreadable | Unanswered::TooLarge => Self::new(StatusCode::BAD_GATEWAY, "bad_answer", "the workspace answered in a way the board does not take"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn outcome(answer: Value) -> Outcome {
        serde_json::from_value::<Report>(answer).unwrap().into()
    }

    #[test]
    fn a_runners_message_is_shown_as_far_as_it_can_be() {
        let odd = outcome(json!({ "ok": true, "message": "a\u{202e}b\nc\u{e0041}d", "messageSaid": { "code": "refresh.done" } }));
        assert_eq!(odd.message.text, "a b c  d");
        assert_eq!(odd.message.said.unwrap().code, "refresh.done");
        let long = outcome(json!({ "ok": false, "message": "é".repeat(3000), "messageSaid": { "code": "refresh.done" } }));
        assert_eq!((long.message.text.chars().count(), long.message.said), (2000, None));
        assert_eq!(outcome(json!({ "ok": true, "messageSaid": "<b>" })).message, Sentence::plain(""));
    }

    #[test]
    fn what_else_an_answer_has_is_read_by_who_asked() {
        let taken = outcome(json!({ "ok": true, "widget": "mail-2", "tile": { "files": 3 } }));
        assert_eq!(taken.said::<TileName>("widget").as_deref(), Some("mail-2"));
        assert_eq!((taken.said::<u8>("tile"), taken.said::<u8>("script")), (None, None));
    }

    #[test]
    fn a_wait_is_said_in_whole_seconds() {
        assert_eq!(Outcome::late(Duration::from_secs(60)).message.text, "The workspace did not answer within 60 seconds.");
        assert_eq!(Outcome::late(Duration::from_millis(600)).message.text, "The workspace did not answer within 1 second.");
    }
}
