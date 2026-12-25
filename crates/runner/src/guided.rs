//! What a person is led through at the page, step by step, while a program here waits for them: connecting a service for a
//! tile, or signing an agent in.
//!
//! There is one at a time of each kind. Its steps go to the hub one after another, in their order. What the person pastes
//! comes back sealed for a key that is made for this one time, so the hub passes on what it cannot read.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use futures_util::future::BoxFuture;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_log::Log;
use tilee_rules::said::Sentence;
use tilee_rules::text::{trim, units};
use tokio::sync::mpsc::{Receiver, Sender, UnboundedReceiver, UnboundedSender, channel, unbounded_channel};
use tokio::sync::{oneshot, watch};
use tokio::task::JoinHandle;
use tokio::time::{Instant, sleep_until, timeout};

use crate::hub::{Hub, Id, Patience};
use crate::said::say;
use crate::sealed::{Key, Purpose, Sealed};
use crate::triggers::{Answer, Kinds};

/// In minutes, for all of it, with the time that the person needs.
const LIMIT: u64 = 10;
const SENDING: Patience = Patience { least: Duration::from_secs(1), most: Duration::from_secs(30), tries: u32::MAX };
/// Nobody waits longer at the page for a step.
const GIVEN_UP: Duration = Duration::from_secs(LIMIT * 60);
/// So many codes that cannot be read end it.
const TRIES: u32 = 3;
/// More than any code, or the address that a service leads back to.
const PASTED_MAX: usize = 2000;

/// What people are led through.
pub struct Way {
    /// Its name in the hub's paths and in the log.
    pub name: &'static str,
    /// The triggers by which the hub passes on what the person does at the page.
    pub code: &'static str,
    pub cancel: &'static str,
    pub says: fn(Moment) -> Sentence,
}

/// When there is something to say that is about the way itself, and not about what it leads to.
pub enum Moment {
    /// The person wants to begin while there is another one.
    Busy,
    /// Or while the runner ends.
    Ending,
    /// A code came for one that is not there.
    NotThere,
    /// A code came that nobody asked for.
    NotAsked,
    /// A code cannot be read, and the person may paste it again.
    Again(Sentence),
    /// It was the last of so many tries.
    LastTry(Sentence, u32),
    Cancelled,
    /// After so many minutes.
    TooLong(u64),
    /// The runner ends meanwhile.
    Interrupted,
}

/// All of one kind. A copy of it is the same one.
#[derive(Clone)]
pub struct Guided(Arc<Inner>);

struct Inner {
    way: &'static Way,
    now: Mutex<Option<Going>>,
    is_ending: watch::Sender<bool>,
    hub: Hub,
    log: Log,
}

struct Going {
    id: Id,
    /// Closed once it is over, whatever is still to be sent of it.
    tell: Sender<Told>,
    task: JoinHandle<()>,
}

/// What the person does at the page meanwhile.
enum Told {
    Pasted(Sealed, oneshot::Sender<Answer>),
    Cancel,
}

/// How it ended.
#[derive(Debug, PartialEq, Eq)]
pub struct Over {
    pub ok: bool,
    /// For the log.
    pub reason: &'static str,
    pub said: Sentence,
}

impl Over {
    pub fn no(reason: &'static str, said: Sentence) -> Self {
        Self { ok: false, reason, said }
    }
}

impl Guided {
    pub fn new(way: &'static Way, hub: Hub, log: Log) -> Self {
        Self(Arc::new(Inner { way, now: Mutex::default(), is_ending: watch::Sender::new(false), hub, log }))
    }

    /// What the hub passes on of the person.
    pub fn answer(&self, kinds: &mut Kinds) {
        #[derive(Deserialize)]
        struct Code {
            #[serde(alias = "connect", alias = "login")]
            of: Id,
            #[serde(flatten)]
            code: Sealed,
        }
        #[derive(Deserialize)]
        struct Cancel {
            #[serde(alias = "connect", alias = "login")]
            of: Id,
        }
        let this = self.clone();
        kinds.add(self.0.way.code, move |Code { of, code }: Code| {
            let (tell, says) = (this.told_of(&of), this.0.way.says);
            async move {
                let (answer, heard) = oneshot::channel();
                let not_there = || Answer::no(says(Moment::NotThere));
                let Some(tell) = tell else { return not_there() };
                let _ = tell.send(Told::Pasted(code, answer)).await;
                heard.await.unwrap_or_else(|_| not_there())
            }
        });
        let this = self.clone();
        kinds.add(self.0.way.cancel, move |Cancel { of }: Cancel| {
            let tell = this.told_of(&of);
            async move {
                let Some(tell) = tell else { return Answer::yes_with(Sentence::plain("it had already ended")) };
                let _ = tell.send(Told::Cancel).await;
                tell.closed().await;
                Answer::yes()
            }
        });
    }

    fn now(&self) -> MutexGuard<'_, Option<Going>> {
        self.0.now.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn told_of(&self, id: &Id) -> Option<Sender<Told>> {
        self.now().as_ref().filter(|going| going.id == *id && !going.tell.is_closed()).map(|going| going.tell.clone())
    }

    pub fn is_going(&self) -> bool {
        self.now().as_ref().is_some_and(|going| !going.tell.is_closed())
    }

    /// Begins one, about something with a name for the log. `lead` leads the person through it; all that comes of it is
    /// said in its steps.
    pub fn begin(&self, id: Id, (kind, name): (&'static str, String), lead: impl for<'a> FnOnce(&'a mut Guide) -> BoxFuture<'a, Over> + Send + 'static) {
        let Inner { way, hub, log, is_ending, .. } = &*self.0;
        let (steps, to_send) = unbounded_channel();
        let sending = send(way.name, id.clone(), to_send, hub.clone(), log.clone());
        let shows = steps.clone();
        let say_over = move |over: Over| {
            let came = if over.ok { Answer::yes_with(over.said) } else { Answer::no(over.said) };
            let _ = steps.send(json!(Done { step: "done", came }));
        };
        let mut now = self.now();
        let is_going = now.as_ref().is_some_and(|going| !going.tell.is_closed());
        if *is_ending.borrow() || is_going {
            let why = (way.says)(if is_going { Moment::Busy } else { Moment::Ending });
            log.warn(&format!("{}.refused", way.name), &[(way.name, &id), (kind, &name), ("reason", &why.text)]);
            say_over(Over::no("refused", why));
            tokio::spawn(sending);
            return;
        }
        let (tell, told) = channel(1);
        let (log, way, is_ending, of) = (log.clone(), *way, is_ending.subscribe(), id.clone());
        let task = tokio::spawn(async move {
            log.info(&format!("{}.start", way.name), &[(way.name, &of), (kind, &name)]);
            let mut guide = Guide { way, id: of.clone(), steps: shows, told, is_ending, ends: Instant::now() + Duration::from_secs(LIMIT * 60), key: None, label: None, unread: 0 };
            // What it holds is gone with its end, and with the last sender of steps the sending ends too.
            let lead = async move {
                let over = lead(&mut guide).await;
                // Another one can begin from here on.
                drop(guide);
                log.info(&format!("{}.end", way.name), &[(way.name, &of), (kind, &name), ("ok", &over.ok), ("reason", &over.reason)]);
                say_over(over);
            };
            tokio::join!(lead, sending);
        });
        *now = Some(Going { id, tell, task });
    }

    /// Ends the one that is going, and waits until its person knows of it. None begins any more.
    pub async fn stop(&self) {
        self.0.is_ending.send_replace(true);
        let going = self.now().take();
        if let Some(Going { task, .. }) = going {
            let _ = task.await;
        }
    }
}

/// One person's way through it. Its key is gone with it.
pub struct Guide {
    way: &'static Way,
    id: Id,
    steps: UnboundedSender<Value>,
    told: Receiver<Told>,
    is_ending: watch::Receiver<bool>,
    ends: Instant,
    /// What the next code is sealed for, while one is asked for.
    key: Option<Key>,
    /// What the person is told that the code is.
    label: Option<String>,
    unread: u32,
}

impl Guide {
    /// Shows the person a step.
    pub fn show(&self, step: Value) {
        let _ = self.steps.send(step);
    }

    /// Asks the person for a code, with a label for it.
    pub fn ask(&mut self, label: Option<String>) {
        self.label = label;
        self.ask_again();
    }

    fn ask_again(&mut self) {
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

    /// Waits for the line that the person pastes, or for whatever ends it before: the person, its time, or the runner's end.
    /// Nothing is lost when the waiting is given up.
    pub async fn hears(&mut self) -> Result<String, Over> {
        let over = |reason, moment| Over::no(reason, (self.way.says)(moment));
        loop {
            let (sealed, answer) = tokio::select! {
                told = self.told.recv() => match told {
                    Some(Told::Pasted(sealed, answer)) => (sealed, answer),
                    Some(Told::Cancel) | None => return Err(over("cancelled", Moment::Cancelled)),
                },
                () = sleep_until(self.ends) => return Err(over("time-limit", Moment::TooLong(LIMIT))),
                _ = self.is_ending.wait_for(|is_ending| *is_ending) => return Err(over("runner-stopping", Moment::Interrupted)),
            };
            let Some(key) = self.key.take() else {
                let _ = answer.send(Answer::no((self.way.says)(Moment::NotAsked)));
                continue;
            };
            if let Some(line) = read(&key, &sealed, &self.id) {
                let _ = answer.send(Answer::yes());
                return Ok(line);
            }
            self.unread += 1;
            let why = say!("code.not_decrypted");
            if self.unread == TRIES {
                let _ = answer.send(Answer::no(why.clone()));
                return Err(over("code-unreadable", Moment::LastTry(why, TRIES)));
            }
            self.ask_again();
            let _ = answer.send(Answer::no((self.way.says)(Moment::Again(why))));
        }
    }
}

/// The line that the person pasted. Whatever comes of it, its key is used up.
fn read(key: &Key, sealed: &Sealed, id: &Id) -> Option<String> {
    let text = key.open(sealed, Purpose::Pasted(&id.to_string()))?;
    let line = trim(&text);
    let is_line = !line.is_empty() && units(line) <= PASTED_MAX && !line.contains(|c: char| c.is_ascii_control());
    is_line.then(|| line.to_owned())
}

#[derive(Serialize)]
struct Done {
    step: &'static str,
    #[serde(flatten)]
    came: Answer,
}

/// Until the last step is sent, and whoever could make another is gone.
async fn send(name: &'static str, id: Id, mut steps: UnboundedReceiver<Value>, hub: Hub, log: Log) {
    let path = format!("/api/workspace/{name}s/{id}/steps");
    while let Some(step) = steps.recv().await {
        let sent = SENDING
            .with(|| hub.post(&path, &step), |failure, pause| log.warn(&format!("{name}.step.retry"), &[(name, &id), ("error", failure), ("retryInMs", &pause.as_millis())]));
        match timeout(GIVEN_UP, sent).await {
            Ok(Ok(())) => {}
            Ok(Err(refused)) => log.warn(&format!("{name}.step.rejected"), &[(name, &id), ("error", &refused)]),
            Err(_) => log.warn(&format!("{name}.step.dropped"), &[(name, &id)]),
        }
    }
}

#[cfg(test)]
mod tests {
    use futures_util::FutureExt as _;
    use tilee_stand_ins::Web;

    use super::*;
    use crate::sealed::PublicKey;
    use crate::sealed::tests::seal;

    static WAY: Way = Way {
        name: "connect",
        code: "connect-code",
        cancel: "connect-cancel",
        says: |moment| match moment {
            Moment::Busy => Sentence::plain("busy"),
            Moment::Ending => Sentence::plain("ending"),
            Moment::NotThere => Sentence::plain("not there"),
            Moment::NotAsked => Sentence::plain("not asked"),
            Moment::Again(why) => Sentence::plain(format!("again: {}", why.text)),
            Moment::LastTry(why, tries) => Sentence::plain(format!("the last of {tries}: {}", why.text)),
            Moment::Cancelled => say!("connect.stopped_cancelled"),
            Moment::TooLong(minutes) => Sentence::plain(format!("longer than {minutes}")),
            Moment::Interrupted => Sentence::plain("interrupted"),
        },
    };

    struct Page {
        guided: Guided,
        kinds: Kinds,
        web: Web,
    }

    impl Page {
        async fn open() -> Self {
            let (web, hub) = crate::hub::tests::hub(async |_| tilee_stand_ins::Reply::ok("{}")).await;
            let (guided, mut kinds) = (Guided::new(&WAY, hub, Log::new(Box::new(drop))), Kinds::default());
            guided.answer(&mut kinds);
            Self { guided, kinds, web }
        }

        /// Leads somebody who is asked for two codes, one after the other.
        fn begin(&self, id: &str) {
            let id = Id::try_from(id.to_owned()).unwrap();
            self.guided.begin(id, ("widget", "mail".into()), |guide| {
                async {
                    guide.show(json!({ "step": "link" }));
                    guide.ask(Some("The code".into()));
                    let first = match guide.hears().await {
                        Ok(first) => first,
                        Err(over) => return over,
                    };
                    guide.ask(None);
                    let second = guide.hears().await;
                    second.map_or_else(|over| over, |second| Over { ok: true, reason: "done", said: Sentence::plain(format!("{first} {second}")) })
                }
                .boxed()
            });
        }

        /// The step that came as the `n`th of one of these.
        async fn step(&self, id: &str, n: usize) -> Value {
            loop {
                let path = format!("/api/workspace/connects/{id}/steps");
                if let Some(asked) = self.web.asked().into_iter().filter(|asked| asked.path == path).nth(n) {
                    return serde_json::from_slice(&asked.body).unwrap();
                }
                tokio::time::sleep(Duration::from_millis(2)).await;
            }
        }

        async fn asks(&self, kind: &str, carried: Value) -> Value {
            let mut trigger = json!({ "id": "t", "type": kind });
            trigger.as_object_mut().unwrap().extend(carried.as_object().unwrap().clone());
            json!(self.kinds.carry_out(serde_json::from_value(trigger).unwrap()).await)
        }

        /// Pastes a code for the key of a step; what is said to that.
        async fn pastes(&self, id: &str, step: &Value, code: &str) -> String {
            let key: PublicKey = serde_json::from_value(step["publicKey"].clone()).unwrap();
            let mut carried = seal(code, &key, "board-login-code", id);
            carried["connect"] = json!(id);
            self.asks("connect-code", carried).await["message"].as_str().unwrap().to_owned()
        }
    }

    #[tokio::test]
    async fn a_person_is_led_step_by_step_and_each_key_opens_one_code() {
        let page = Page::open().await;
        page.begin("cn_1");
        assert_eq!(page.step("cn_1", 0).await, json!({ "step": "link" }));
        let first = page.step("cn_1", 1).await;
        assert_eq!((&first["step"], &first["label"], page.guided.is_going()), (&json!("need-code"), &json!("The code"), true));
        // Lines that nobody would type, and one for a key of before.
        assert_eq!(page.pastes("cn_1", &first, "two\nlines").await, "again: The code could not be decrypted.");
        let again = page.step("cn_1", 2).await;
        assert_eq!((&again["label"], again["publicKey"] == first["publicKey"]), (&json!("The code"), false));
        assert_eq!(page.pastes("cn_1", &first, "4711").await, "again: The code could not be decrypted.");
        assert_eq!(page.pastes("cn_1", &page.step("cn_1", 3).await, " 4711\n").await, "");
        assert_eq!(page.pastes("cn_1", &page.step("cn_1", 4).await, "0815").await, "");
        assert_eq!(page.step("cn_1", 5).await, json!({ "step": "done", "ok": true, "message": "4711 0815" }));
        assert_eq!(page.pastes("cn_1", &first, "4711").await, "not there");
        assert_eq!(page.asks("connect-cancel", json!({ "connect": "cn_1" })).await["ok"], true);
        assert!(!page.guided.is_going());

        page.begin("cn_2");
        for step in 1..=2 {
            assert_eq!(page.pastes("cn_2", &page.step("cn_2", step).await, "").await, "again: The code could not be decrypted.");
        }
        assert_eq!(page.pastes("cn_2", &page.step("cn_2", 3).await, "").await, "The code could not be decrypted.");
        assert_eq!(page.step("cn_2", 4).await["message"], "the last of 3: The code could not be decrypted.");
    }

    #[tokio::test]
    async fn there_is_one_at_a_time_until_it_is_cancelled_or_the_runner_ends() {
        let page = Page::open().await;
        page.begin("cn_1");
        page.step("cn_1", 1).await;
        page.begin("cn_2");
        assert_eq!(page.step("cn_2", 0).await, json!({ "step": "done", "ok": false, "message": "busy" }));
        assert_eq!(page.asks("connect-cancel", json!({ "connect": "cn_2" })).await["message"], "it had already ended");
        assert_eq!(page.asks("connect-cancel", json!({ "connect": "cn_1" })).await, json!({ "ok": true, "message": "" }));
        let done = json!({ "step": "done", "ok": false, "message": "The connection was cancelled.", "messageSaid": { "code": "connect.stopped_cancelled" } });
        assert_eq!(page.step("cn_1", 2).await, done);

        page.begin("cn_3");
        page.step("cn_3", 1).await;
        page.guided.stop().await;
        assert_eq!(page.step("cn_3", 2).await["message"], "interrupted");
        page.begin("cn_4");
        assert_eq!(page.step("cn_4", 0).await["message"], "ending");
    }
}
