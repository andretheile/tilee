//! One request to Telegram's Bot API. The bot's token is in the path of each, so no address and no failure
//! of [`crate::request`] ever leaves this file: what is told is a [`BotFailure`].

use std::path::PathBuf;
use std::time::Duration;

use bytes::{Bytes, BytesMut};
use hyper::header::{CONTENT_LENGTH, HeaderValue};
use serde_json::Value;
use tilee_rules::{json, text};
use url::Url;

use crate::connect::{Net, code_of};
use crate::request::{Answer, Ask, Failure};

/// The most of an answer to anything but the question for updates and for a file.
const ANSWER_MOST: usize = 1024 * 1024;
/// What is kept of an answer that is too large.
const HEAD: usize = 64 * 1024;
/// The shortest secret there is in a token.
const SECRET_LEAST: usize = 30;

/// What Telegram did of something it was asked to do, when that is not all of it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Undone {
    /// Nothing, and it may do it later: after this time, where it named one.
    NotYet { after: Option<Duration> },
    /// Nothing, and asking again would change nothing.
    Refused,
    /// Nothing, because the topic is not there any more, or the bot has none now.
    NoTopic,
    /// Nobody knows: the request may have arrived. Asked again, it could be done twice.
    Perhaps,
    /// The file is larger than the hub takes.
    TooLarge,
}

/// Why Telegram did not do what it was asked to. It never holds the bot's token.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{kind}{}{}{}{detail}", if .status.is_some() { " " } else { "" }, .status.map(|status| status.to_string()).unwrap_or_default(), if .detail.is_empty() { "" } else { " " })]
pub struct BotFailure {
    pub undone: Undone,
    kind: &'static str,
    pub(super) status: Option<u16>,
    /// The system's name for why, or Telegram's own words.
    pub(super) detail: String,
}

impl BotFailure {
    /// What Telegram said, for the person whose message it was.
    pub fn reason(&self) -> String {
        match self.status {
            Some(status) if self.detail.is_empty() => status.to_string(),
            Some(status) => format!("{status}, {}", self.detail),
            None => self.detail.clone(),
        }
    }

    fn new(undone: Undone, kind: &'static str, detail: impl Into<String>) -> Self {
        Self { undone, kind, status: None, detail: detail.into() }
    }

    /// An answer that is not one of the API's.
    pub(super) fn invalid(what: &'static str) -> Self {
        Self::new(Undone::Perhaps, "invalid", what)
    }

    pub(super) fn too_large() -> Self {
        Self::new(Undone::TooLarge, "too_large", "")
    }

    /// There is no token to ask with.
    pub(super) fn is_token(&self) -> bool {
        self.kind == "token"
    }

    fn of(failure: &Failure) -> Self {
        let undone = match failure {
            Failure::TooLarge { .. } => Undone::TooLarge,
            failure if failure.may_have_arrived() => Undone::Perhaps,
            _ => Undone::NotYet { after: None },
        };
        match failure {
            Failure::Connect { why, .. } | Failure::Tls { why, .. } => Self::new(undone, "network", *why),
            Failure::Timeout { .. } | Failure::TooLarge { .. } => Self::new(undone, failure.code(), ""),
            _ => Self::new(undone, "network", failure.code()),
        }
    }

    /// Telegram's own no.
    fn refused(status: u16, detail: String, retry_after: Option<u64>) -> Self {
        let gone = ["thread not found", "topic_deleted", "topic not found"];
        let undone = match status {
            429 => Undone::NotYet { after: Some(Duration::from_secs(retry_after.unwrap_or(5).min(24 * 60 * 60))) },
            // What stands in front of Telegram may say so after Telegram did it.
            500.. => Undone::Perhaps,
            400 if gone.iter().any(|words| detail.to_ascii_lowercase().contains(words)) => Undone::NoTopic,
            _ => Undone::Refused,
        };
        Self { undone, kind: "refused", status: Some(status), detail }
    }
}

/// The file has no bot token.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct NoToken(&'static str);

pub(super) struct Api {
    pub token_file: PathBuf,
    pub url: Url,
    pub net: Net,
}

/// An answer to the question for updates.
pub(super) enum Updates {
    All(Value),
    /// More than fits, of which this is the beginning.
    TooLarge(Bytes),
}

impl Api {
    /// Read anew for every request, so that a new token needs no restart.
    pub fn token(&self) -> Result<String, NoToken> {
        let text = std::fs::read_to_string(&self.token_file).map_err(|error| NoToken(code_of(&error)))?;
        let token = text.trim_ascii_end();
        let is_token = |(number, secret): (&str, &str)| {
            (5..=15).contains(&number.len()) && number.bytes().all(|b| b.is_ascii_digit()) && (SECRET_LEAST..=80).contains(&secret.len()) && secret.bytes().all(in_secret)
        };
        if token.split_once(':').is_some_and(is_token) { Ok(token.to_owned()) } else { Err(NoToken("not a token")) }
    }

    /// The `result` of a method.
    pub async fn call(&self, method: &str, parameters: &Value) -> Result<Value, BotFailure> {
        let ask = Ask::post(self.address(&format!("bot{{}}/{method}"))?, "application/json", parameters.to_string());
        self.result(ask, self.net.patience).await
    }

    /// The same with a file, for which there is more time.
    pub async fn upload(&self, method: &str, kind: &str, form: Vec<u8>) -> Result<Value, BotFailure> {
        let mut ask = Ask::post(self.address(&format!("bot{{}}/{method}"))?, "", form);
        let kind = HeaderValue::from_str(kind).map_err(|_| BotFailure::invalid("form"))?;
        ask.headers.insert(hyper::header::CONTENT_TYPE, kind);
        self.result(ask, self.net.seconds(120)).await
    }

    /// Waits up to `wait` for updates. An answer may have `most` bytes.
    pub async fn updates(&self, parameters: &Value, wait: Duration, most: usize) -> Result<Updates, BotFailure> {
        let ask = Ask::post(self.address("bot{}/getUpdates")?, "application/json", parameters.to_string());
        let mut answer = self.net.ask_configured(ask, wait + self.net.patience).await.map_err(|failure| BotFailure::of(&failure))?;
        let declared: usize = answer.header(CONTENT_LENGTH).and_then(|length| length.parse().ok()).unwrap_or(0);
        let mut read = BytesMut::new();
        while let Some(piece) = answer.piece().await.map_err(|failure| BotFailure::of(&failure))? {
            read.extend_from_slice(&piece);
            if read.len() > most || (declared > most && read.len() >= HEAD) {
                break;
            }
        }
        if answer.status.is_success() && read.len().max(declared) > most {
            read.truncate(HEAD);
            return Ok(Updates::TooLarge(read.freeze()));
        }
        result(answer.status.as_u16(), &read).map(Updates::All)
    }

    /// What lies at a path that `getFile` named.
    pub async fn file(&self, path: &str, most: usize) -> Result<Bytes, BotFailure> {
        let plain = |b: u8| b.is_ascii_alphanumeric() || b"_./-".contains(&b);
        if !(1..=256).contains(&path.len()) || !path.bytes().all(plain) || path.contains("..") {
            return Err(BotFailure { undone: Undone::Refused, ..BotFailure::invalid("file path") });
        }
        let answer = self.ask(Ask::get(self.address(&format!("file/bot{{}}/{path}"))?), self.net.seconds(120)).await?;
        if !answer.status.is_success() {
            return Err(BotFailure::refused(answer.status.as_u16(), String::new(), None));
        }
        answer.bytes(most).await.map_err(|failure| BotFailure::of(&failure))
    }

    /// The address of a path, in which `{}` stands for the token.
    fn address(&self, path: &str) -> Result<Url, BotFailure> {
        let token = self.token().map_err(|NoToken(why)| BotFailure::new(Undone::NotYet { after: None }, "token", why))?;
        let base = self.url.as_str().trim_end_matches('/');
        Url::parse(&format!("{base}/{}", path.replace("{}", &token))).map_err(|_| BotFailure::invalid("address"))
    }

    async fn ask(&self, ask: Ask, within: Duration) -> Result<Answer, BotFailure> {
        self.net.ask_configured(ask, within).await.map_err(|failure| BotFailure::of(&failure))
    }

    async fn result(&self, ask: Ask, within: Duration) -> Result<Value, BotFailure> {
        let answer = self.ask(ask, within).await?;
        let status = answer.status.as_u16();
        // The request was done, whatever became of its answer.
        let body = answer.bytes(ANSWER_MOST).await.map_err(|failure| BotFailure { undone: Undone::Perhaps, ..BotFailure::of(&failure) })?;
        result(status, &body)
    }
}

/// What an answer says: its `result`, or Telegram's no.
fn result(status: u16, body: &[u8]) -> Result<Value, BotFailure> {
    let no_answer = || BotFailure { status: Some(status), ..BotFailure::invalid("") };
    let Ok(Value::Object(mut answer)) = json::parse(&String::from_utf8_lossy(body)) else { return Err(no_answer()) };
    if answer.get("ok") == Some(&Value::Bool(true)) && (200..300).contains(&status) {
        return Ok(answer.remove("result").unwrap_or_default());
    }
    let said = answer.get("error_code").and_then(Value::as_u64).and_then(|code| code.try_into().ok()).unwrap_or(status);
    let retry_after = answer.get("parameters").and_then(|parameters| parameters["retry_after"].as_u64()).filter(|seconds| *seconds > 0);
    Err(BotFailure::refused(said, words(answer.get("description").and_then(Value::as_str).unwrap_or_default()), retry_after))
}

/// Telegram's words in one line, without a word that could hold the token.
fn words(description: &str) -> String {
    let secret = |word: &&str| word.split(|c: char| !(c.is_ascii() && in_secret(c as u8))).any(|part| part.len() >= SECRET_LEAST);
    let words = description.split(|c: char| c.is_control() || c.is_whitespace()).filter(|word| !word.is_empty());
    let words: Vec<_> = words.map(|word| if secret(&word) { "[token]" } else { word }).collect();
    text::first(&words.join(" "), 200).to_owned()
}

fn in_secret(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'-'
}

#[cfg(test)]
mod tests {
    use super::*;

    fn refused(status: u16, body: &str) -> BotFailure {
        result(status, body.as_bytes()).unwrap_err()
    }

    #[test]
    fn a_refusal_says_whether_to_ask_again() {
        let undone = |body: &str| refused(400, body).undone;
        assert_eq!(undone(r#"{"ok":false,"error_code":429,"parameters":{"retry_after":7}}"#), Undone::NotYet { after: Some(Duration::from_secs(7)) });
        assert_eq!(undone(r#"{"ok":false,"error_code":429}"#), Undone::NotYet { after: Some(Duration::from_secs(5)) });
        assert_eq!(undone(r#"{"ok":false,"error_code":429,"parameters":{"retry_after":99999999}}"#), Undone::NotYet { after: Some(Duration::from_secs(86_400)) });
        assert_eq!(undone(r#"{"ok":false,"error_code":403,"description":"Forbidden: bot was blocked by the user"}"#), Undone::Refused);
        assert_eq!(undone(r#"{"ok":false,"error_code":502}"#), Undone::Perhaps);
        assert_eq!(undone(r#"{"ok":false,"description":"Bad Request: message thread not found"}"#), Undone::NoTopic);
        assert_eq!(undone(r#"{"ok":false,"description":"Bad Request: TOPIC_DELETED"}"#), Undone::NoTopic);
        assert_eq!(undone(r#"{"ok":false,"error_code":"429"}"#), Undone::Refused);
        for strange in ["", "<html>", "[]", "null", "{\"ok\":true"] {
            assert_eq!(undone(strange), Undone::Perhaps, "{strange}");
        }
        // Not an answer of the API's, for all it says of itself.
        assert_eq!(refused(502, r#"{"ok":true,"result":1}"#).undone, Undone::Perhaps);
    }

    #[test]
    fn a_failure_is_told_shortly_and_without_the_token() {
        let secret = "x".repeat(35);
        let failure = refused(400, &format!(r#"{{"ok":false,"error_code":400,"description":"Bad\nRequest: https://api.telegram.org/bot12345678:{secret}/sendMessage failed"}}"#));
        assert_eq!(failure.to_string(), "refused 400 Bad Request: [token] failed");
        assert_eq!(failure.reason(), "400, Bad Request: [token] failed");
        assert_eq!(refused(502, "<html>").to_string(), "invalid 502");
        let unreachable = BotFailure::of(&Failure::Connect { host: "api.telegram.org".into(), why: "ECONNREFUSED" });
        assert_eq!((unreachable.to_string(), unreachable.undone), ("network ECONNREFUSED".into(), Undone::NotYet { after: None }));
        assert!(words(&"word ".repeat(100)).len() <= 200);
    }
}
