//! The line on which the hub asks: one answer that never ends, as a stream of events.
//!
//! While the runner holds it, the workspace counts as there. When it breaks off, the runner is back on it as soon as
//! the hub takes it again.

use std::collections::VecDeque;
use std::fmt;
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tilee_log::Log;
use tilee_net::header::{ACCEPT, HeaderValue};
use tilee_net::{HeaderMap, Method, StatusCode};
use tilee_rules::abilities::Abilities;
use tokio::sync::mpsc;
use tokio::task::JoinSet;
use tokio::time::timeout;

use super::{Hub, HubFailure, KNOWS, Patience, Standing};

/// The hub says something every 25 seconds, if only that it is there. After so long without a word the line is dead.
const SILENCE: Duration = Duration::from_secs(60);
/// The line itself has no end.
const ENDLESS: Duration = Duration::from_secs(100 * 365 * 24 * 60 * 60);
const AGAIN: Patience = Patience { least: Duration::from_secs(1), most: Duration::from_secs(30), ..Patience::ENDLESS };
/// The largest event. The hub sends the files of whole tiles in one.
const MOST: usize = 64 << 20;
/// So many events wait for whoever takes them.
const WAITING: usize = 64;

/// An id that the hub gave to something: a trigger, a run, a job. It can stand in a path as it is.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String")]
pub struct Id(String);

impl TryFrom<String> for Id {
    type Error = &'static str;

    fn try_from(text: String) -> Result<Self, &'static str> {
        let is_id = (1..=128).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"_.:-".contains(&byte)) && !text.bytes().all(|byte| byte == b'.');
        if is_id { Ok(Self(text)) } else { Err("not an id of the hub's") }
    }
}

impl fmt::Display for Id {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// Something that the hub asks for.
#[derive(Clone, Debug, Deserialize)]
pub struct Trigger {
    pub id: Id,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(flatten)]
    carries: Map<String, Value>,
}

impl Trigger {
    /// The names in it that are ids, for the log. Whatever else it carries may be somebody's words, or a secret.
    pub fn about(&self) -> String {
        const IDS: [&str; 13] = ["widget", "run", "sha", "agent", "origin", "mode", "model", "effort", "login", "connect", "check", "job", "entry"];
        // A secret's name is one. A file's is the person's own.
        let name = self.kind.starts_with("secret-").then_some("name");
        let ids = IDS.into_iter().chain(name).filter_map(|name| Some((name, Id::try_from(self.carries.get(name)?.as_str()?.to_owned()).ok()?)));
        ids.map(|(name, id)| format!("{name}={id}")).collect::<Vec<_>>().join(" ")
    }

    /// What goes with it, in the form that its kind has.
    pub fn read<T: DeserializeOwned>(self) -> Result<T, serde_json::Error> {
        T::deserialize(Value::Object(self.carries))
    }
}

#[derive(Debug)]
pub enum Came {
    /// The hub has the workspace on its line, for the first time or again. What it knows of it may be old.
    Connected,
    Asked(Trigger),
}

/// The line, held until this value is dropped.
pub struct Line {
    came: mpsc::Receiver<Came>,
    _held: JoinSet<()>,
}

impl Line {
    /// What comes next.
    pub async fn next(&mut self) -> Came {
        match self.came.recv().await {
            Some(came) => came,
            // It is held as long as there is somebody to take what comes.
            None => std::future::pending().await,
        }
    }
}

impl Hub {
    /// Holds the line at this path. `knows`: what the runner can do beyond what every runner does.
    pub fn line(&self, path: &'static str, knows: &Abilities, log: Log) -> Line {
        let (says, came) = mpsc::channel(WAITING);
        let knows = HeaderValue::try_from(knows.to_string()).unwrap_or_else(|_| HeaderValue::from_static(""));
        let holder = Holder { hub: self.clone(), path, knows, log, says };
        let mut held = JoinSet::new();
        held.spawn(holder.hold());
        Line { came, _held: held }
    }
}

struct Holder {
    hub: Hub,
    path: &'static str,
    knows: HeaderValue,
    log: Log,
    says: mpsc::Sender<Came>,
}

impl Holder {
    async fn hold(self) {
        let standing = &self.hub.0.standing;
        let mut failed = 0;
        loop {
            let (failure, broke) = match self.open().await {
                Ok(answer) => {
                    failed = 0;
                    self.log.info("triggers.connected", &[]);
                    standing.send_replace(Standing::OnLine);
                    let _ = self.says.send(Came::Connected).await;
                    let broke = self.listen(answer).await;
                    standing.send_replace(Standing::Unknown);
                    (None, broke)
                }
                Err(failure) => {
                    // One that is away after that has said nothing else.
                    if matches!(failure, HubFailure::Refused { status: StatusCode::UNAUTHORIZED, .. }) {
                        standing.send_replace(Standing::Refused);
                    }
                    let why = failure.to_string();
                    (Some(failure), why)
                }
            };
            let pause = AGAIN.pause(failed, failure.as_ref());
            failed = failed.saturating_add(1);
            let event = if failure.is_some() { "triggers.connect-failed" } else { "triggers.disconnected" };
            self.log.warn(event, &[("reason", &broke), ("retryInMs", &pause.as_millis())]);
            tokio::time::sleep(pause).await;
        }
    }

    async fn open(&self) -> Result<tilee_net::Answer, HubFailure> {
        let headers = HeaderMap::from_iter([(ACCEPT, HeaderValue::from_static("text/event-stream")), (KNOWS, self.knows.clone())]);
        let asked = format!("GET {}", self.path);
        let opened = self.hub.send(Method::GET, self.path, &asked, headers, Vec::new(), ENDLESS);
        timeout(SILENCE, opened).await.unwrap_or_else(|_| {
            let host = self.hub.0.at.clone();
            Err(HubFailure::Away { asked, why: tilee_net::Failure::Timeout { host, within: SILENCE } })
        })
    }

    /// Hands on what comes, until the line breaks off; why it did.
    async fn listen(&self, mut answer: tilee_net::Answer) -> String {
        let mut events = Events::default();
        loop {
            let piece = match timeout(SILENCE, answer.piece()).await {
                Err(_) => return "no word from the hub".to_owned(),
                Ok(Err(failure)) => return failure.to_string(),
                Ok(Ok(None)) => return "the hub closed the stream".to_owned(),
                Ok(Ok(Some(piece))) => piece,
            };
            if !events.take(&piece) {
                return format!("the hub sent an event of more than {} MB", MOST >> 20);
            }
            while let Some(event) = events.whole.pop_front() {
                if event.name != "trigger" {
                    continue;
                }
                match serde_json::from_slice(&event.data) {
                    Ok(trigger) => drop(self.says.send(Came::Asked(trigger)).await),
                    Err(error) => self.log.warn("triggers.invalid", &[("reason", &error)]),
                }
            }
        }
    }
}

/// Reads events from pieces that end anywhere: lines of `event:` and `data:`, and an empty line after each event. A line
/// that begins with a colon says only that the hub is there.
#[derive(Default)]
struct Events {
    /// What has come of a line that is not whole.
    line: Vec<u8>,
    begun: Event,
    whole: VecDeque<Event>,
}

#[derive(Debug, Default, PartialEq, Eq)]
struct Event {
    name: String,
    data: Vec<u8>,
}

impl Events {
    /// False when an event is larger than any may be.
    fn take(&mut self, piece: &[u8]) -> bool {
        let mut lines = piece.split(|&byte| byte == b'\n');
        // What stands after the last end of a line is the begin of the next one.
        let rest = lines.next_back().unwrap_or_default();
        for end in lines {
            let mut line = std::mem::take(&mut self.line);
            line.extend_from_slice(end);
            self.take_line(line.strip_suffix(b"\r").unwrap_or(&line));
        }
        self.line.extend_from_slice(rest);
        self.line.len() + self.begun.data.len() <= MOST
    }

    fn take_line(&mut self, line: &[u8]) {
        if line.is_empty() {
            let event = std::mem::take(&mut self.begun);
            if !event.data.is_empty() {
                self.whole.push_back(event);
            }
        } else if let Some(name) = value(line, b"event:") {
            self.begun.name = String::from_utf8_lossy(name).into_owned();
        } else if let Some(data) = value(line, b"data:") {
            if !self.begun.data.is_empty() {
                self.begun.data.push(b'\n');
            }
            self.begun.data.extend_from_slice(data);
        }
    }
}

fn value<'a>(line: &'a [u8], field: &[u8]) -> Option<&'a [u8]> {
    line.strip_prefix(field).map(|value| value.strip_prefix(b" ").unwrap_or(value))
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU32, Ordering};

    use serde_json::json;
    use tilee_rules::abilities::Ability;
    use tilee_stand_ins::Reply;

    use super::super::tests::hub;
    use super::*;

    #[test]
    fn events_come_whole_however_they_are_cut() {
        let stream = b": here\n\nevent: trigger\ndata: {\"a\":\ndata:1}\n\nevent: other\r\ndata: x\r\n\r\nevent: nothing\n\nid: 7\ndata: y\n\n";
        let expected = [("trigger", "{\"a\":\n1}"), ("other", "x"), ("", "y")];
        for size in 1..stream.len() {
            let mut events = Events::default();
            assert!(stream.chunks(size).all(|piece| events.take(piece)));
            let whole: Vec<_> = events.whole.iter().map(|event| (event.name.as_str(), std::str::from_utf8(&event.data).unwrap())).collect();
            assert_eq!(whole, expected, "in pieces of {size}");
        }
    }

    #[test]
    fn an_event_has_an_end() {
        let mut events = Events::default();
        assert!(events.take(b"data: "));
        let piece = vec![b'x'; MOST / 4];
        assert_eq!((0..5).filter(|_| events.take(&piece)).count(), 3);
    }

    #[test]
    fn an_id_can_stand_in_a_path() {
        let read = |id: &str| serde_json::from_value::<Id>(json!(id));
        assert_eq!(read("trg_a-B.9:x").unwrap().to_string(), "trg_a-B.9:x");
        for no in ["", "a/b", "..", ".", "a b", "ä", "a?b", &"a".repeat(129)] {
            assert!(read(no).is_err(), "{no}");
        }
    }

    #[test]
    fn the_log_says_what_a_trigger_is_about_and_nothing_that_is_somebodys() {
        let about = |trigger: Value| serde_json::from_value::<Trigger>(trigger).unwrap().about();
        assert_eq!(about(json!({ "id": "t1", "type": "secret-set", "name": "MAIL_PASSWORD", "box": "sealed" })), "name=MAIL_PASSWORD");
        assert_eq!(about(json!({ "id": "t2", "type": "intake", "widget": "roster", "name": "roster-of-robin.xlsx" })), "widget=roster");
        assert_eq!(about(json!({ "id": "t3", "type": "agent-run", "run": "r1", "mode": "builder", "model": "my own words", "prompt": "words" })), "run=r1 mode=builder");
    }

    #[tokio::test(start_paused = true)]
    async fn the_line_is_held_again_when_it_breaks_off() {
        const TWO: &str = "event: trigger\ndata: {\"id\":\"t1\",\"type\":\"refresh\",\"widget\":\"mail\"}\n\nevent: trigger\ndata: {\"type\":\"x\"}\n\nevent: trigger\ndata: {\"id\":\"t2\",\"type\":\"sleep\"}\n\n";
        let times = AtomicU32::new(0);
        let answer = move |_| {
            let time = times.fetch_add(1, Ordering::Relaxed);
            async move {
                match time {
                    0 => Reply::Raw(format!("HTTP/1.1 200 OK\r\n\r\n: here\n\n{TWO}").into()),
                    1 => Reply::status(401),
                    2 => Reply::status(502),
                    3 => Reply::Raw("HTTP/1.1 200 OK\r\n\r\n".into()),
                    _ => Reply::Silence,
                }
            }
        };
        let (web, hub) = hub(answer).await;
        let mut line = hub.line("/api/workspace/triggers", &[Ability::Scripts].into_iter().collect(), Log::to_stdout());
        assert!(matches!(line.next().await, Came::Connected));
        let Came::Asked(trigger) = line.next().await else { panic!("no trigger") };
        assert_eq!((trigger.id.to_string().as_str(), trigger.kind.as_str()), ("t1", "refresh"));
        #[derive(Deserialize)]
        struct Refresh {
            widget: String,
        }
        assert_eq!(trigger.read::<Refresh>().unwrap().widget, "mail");
        let Came::Asked(trigger) = line.next().await else { panic!("no trigger") };
        assert_eq!(trigger.kind, "sleep");
        assert!(trigger.read::<Refresh>().is_err());

        // It was refused, and the hub was away; then it is there again.
        assert!(matches!(line.next().await, Came::Connected));
        while web.asked().len() < 5 {
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        let asked = &web.asked()[0];
        assert_eq!((asked.header("x-board-knows"), asked.header("accept")), (Some("scripts"), Some("text/event-stream")));
    }
}
