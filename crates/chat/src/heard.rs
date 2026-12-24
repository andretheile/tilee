//! What a workspace says of a run while it goes.

use serde::{Deserialize, Deserializer};
use serde_json::{Value, json};
use tilee_kit::{Answer, Own, Refusal, Sent, read_part};
use tilee_rules::internet::Level;
use tilee_rules::said::Said;
use tilee_rules::say;
use tilee_rules::text::{first, is_space, one_line, spaced, trim, units};
use tilee_storage::Json;

use crate::Chat;
use crate::ending::End;
use crate::routes::gone;
use crate::run::{ErrorKind, Kept, RunError, Underway};
use crate::turns::stop;

/// How long a line of what a run does may be.
const LINE: usize = 120;
/// How long the reason may be why it has another level of internet.
const NOTE: usize = 200;

/// What is said at once, in its order.
pub(crate) struct Batch(Vec<Event>);

enum Event {
    Start(Start),
    Text(Text),
    Activity(Activity),
    /// It is over, and this is its answer.
    End(Box<End>),
}

/// It began, with this much of the internet.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Start {
    internet: Option<Given>,
    #[serde(default, deserialize_with = "from_outside")]
    note_said: Option<Said>,
}

/// More of what it says on the way.
#[derive(Deserialize)]
struct Text {
    text: String,
}

/// What it does now.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Activity {
    label: String,
    #[serde(default, deserialize_with = "from_outside")]
    label_said: Option<Said>,
}

impl Batch {
    pub async fn read(sent: Sent) -> Answer<Self> {
        #[derive(Deserialize)]
        struct Body {
            events: UpTo<Value, 1000>,
        }
        let Body { events: UpTo(events) } = sent.json(2 * 1024 * 1024).await?;
        let read = |(at, event): (usize, Value)| {
            let place = format!("events.{at}");
            Ok(match event["type"].as_str() {
                Some("start") => Event::Start(read_part(event, &place)?),
                Some("text") => Event::Text(read_part(event, &place)?),
                Some("activity") => Event::Activity(read_part(event, &place)?),
                Some("end") => Event::End(read_part(event, &place)?),
                _ => return Err(Refusal::invalid("invalid_body", format!("{place}: an event has the type \"start\", \"text\", \"activity\" or \"end\""))),
            })
        };
        events.into_iter().enumerate().map(read).collect::<Answer<_>>().map(Self)
    }

    /// How the run ended, if that is among it.
    pub fn end(&mut self) -> Option<&mut End> {
        self.0.iter_mut().find_map(|event| if let Event::End(end) = event { Some(&mut **end) } else { None })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Given {
    /// As the runner understood it. What counts is what the hub asked for.
    #[serde(rename = "asked")]
    _asked: Level,
    given: Level,
    /// Why it is not what was asked for.
    #[serde(default)]
    note: Note,
}

#[derive(Default, Deserialize)]
#[serde(try_from = "String")]
struct Note(String);

impl TryFrom<String> for Note {
    type Error = String;

    fn try_from(note: String) -> Result<Self, String> {
        // One that is only a little too long is cut.
        if units(&note) > 4 * NOTE { Err(format!("a note has at most {NOTE} characters")) } else { Ok(Self(note)) }
    }
}

/// A list that has at most `MOST` things.
#[derive(Deserialize)]
#[serde(try_from = "Vec<T>", bound = "T: Deserialize<'de>")]
pub(crate) struct UpTo<T, const MOST: usize>(pub Vec<T>);

impl<T, const MOST: usize> Default for UpTo<T, MOST> {
    fn default() -> Self {
        Self(Vec::new())
    }
}

impl<T, const MOST: usize> TryFrom<Vec<T>> for UpTo<T, MOST> {
    type Error = String;

    fn try_from(list: Vec<T>) -> Result<Self, String> {
        if list.len() > MOST { Err(format!("at most {MOST} at once")) } else { Ok(Self(list)) }
    }
}

/// The code of a sentence that a runner says; none for what is no code.
pub(crate) fn from_outside<'de, D: Deserializer<'de>>(said: D) -> Result<Option<Said>, D::Error> {
    Value::deserialize(said).map(|said| Said::from_outside(&said))
}

impl Chat {
    /// Takes what the workspace says of a run.
    pub(crate) fn hear(&self, own: &Own<'_>, run: &str, Batch(events): Batch) -> Answer<()> {
        let Some((mut kept, _)) = Underway::of(own)?.take_going(run) else {
            return Err(gone(own, run)?);
        };
        self.going.hears(run, own.now(), |_| ());
        for event in events {
            match event {
                Event::Start(Start { internet, note_said }) => {
                    if let Some(given) = internet
                        && self.begins_with(own, &mut kept, given, note_said)?
                    {
                        let (workspaces, account, cancel) = (self.workspaces.clone(), own.id().to_owned(), stop(run));
                        own.after(move || _ = workspaces.tell(&account, cancel));
                        let why = RunError::new(ErrorKind::Cancelled, say!("chat.internet_stopped"));
                        return self.end(own, kept, Some(why), End::default()).map(drop);
                    }
                }
                Event::Text(Text { text }) => {
                    if let Some(text) = self.going.hears(run, own.now(), |so_far| so_far.says(&text)).flatten() {
                        self.show(own, &json!({ "conversation": kept.run.conversation, "run": run, "event": { "type": "text", "text": text } }));
                    }
                }
                Event::Activity(Activity { label, label_said }) => {
                    let line = spaced(&label, is_space);
                    let line = first(trim(&line), LINE);
                    // A line that was cut is not what its code says.
                    let said = label_said.filter(|_| line == label);
                    if self.going.hears(run, own.now(), |so_far| so_far.does(line, said.as_ref())) == Some(true) {
                        let mut event = json!({ "type": "activity", "label": line });
                        if let Some(said) = said {
                            event["labelSaid"] = json!(said);
                        }
                        self.show(own, &json!({ "conversation": kept.run.conversation, "run": run, "event": event }));
                    }
                }
                Event::End(end) => {
                    let error = end.error();
                    return self.end(own, kept, error, *end).map(drop);
                }
            }
        }
        Ok(())
    }

    /// Keeps how much of the internet a run has. Whether that is more than it was started with, so that it must not go on.
    fn begins_with(&self, own: &Own<'_>, kept: &mut Kept, Given { given, note: Note(note), .. }: Given, said: Option<Said>) -> Answer<bool> {
        let Some(internet) = kept.run.internet.as_mut().filter(|internet| internet.given.is_none()) else { return Ok(false) };
        let line = one_line(&note, NOTE);
        internet.note_said = said.filter(|_| !line.is_empty() && line == note);
        internet.note = Some(line).filter(|line| !line.is_empty());
        internet.given = Some(given);
        if given > internet.asked {
            return Ok(true);
        }
        own.keep_run(Some(&Json::of(kept)?), &[])?;
        self.show_run(own, &kept.run)?;
        Ok(false)
    }
}
