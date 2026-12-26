//! What the hub asks for, each carried out once and answered.

use std::collections::{HashMap, VecDeque};
use std::fmt;
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::FutureExt as _;
use futures_util::future::{BoxFuture, Shared};
use serde::Serialize;
use serde_json::{Map, Value};
use tilee_log::Log;
use tilee_rules::said::{Said, Sentence};
use tilee_rules::triggers::Carried;
use tokio::sync::watch;
use tokio::task::JoinSet;

use crate::hub::{Hub, Id, Patience, Trigger};

/// So many are remembered: the hub asks again for what it got no answer to.
const REMEMBERED: usize = 200;
/// The hub gives up on an answer after a minute.
const ANSWERING: Patience = Patience { least: Duration::from_secs(1), most: Duration::from_secs(8), tries: 4 };

/// Whether something was done, and what there is to say about it.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
    ok: bool,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    message_said: Option<Said>,
    /// What was asked for, or came of it.
    #[serde(flatten)]
    with: Map<String, Value>,
}

impl Answer {
    pub fn yes() -> Self {
        Self::new(true, String::new(), None)
    }

    fn new(ok: bool, message: String, message_said: Option<Said>) -> Self {
        Self { ok, message, message_said, with: Map::new() }
    }

    /// The same with one thing more in it.
    #[must_use]
    pub fn with(mut self, name: &str, value: impl Serialize) -> Self {
        self.with.insert(name.to_owned(), serde_json::to_value(value).unwrap_or_default());
        self
    }

    /// It is done, and there is something that the person may want to know.
    pub fn yes_with(Sentence { text, said }: Sentence) -> Self {
        Self::new(true, text, said)
    }

    pub fn no(Sentence { text, said }: Sentence) -> Self {
        Self::new(false, text, said)
    }

    /// It could not be done, for a reason that nobody foresaw a sentence for.
    pub fn failed(why: String) -> Self {
        Self::new(false, why, None)
    }

    /// What a trigger of this kind carries is nothing that the runner can do.
    pub fn unreadable<T: Carried>(why: impl fmt::Display) -> Self {
        Self::failed(format!("the hub asked for {:?} with something that the runner cannot read: {why}", T::KIND))
    }
}

/// Does something that takes the disk's time, away from everything that must not wait for it.
pub async fn aside(work: impl FnOnce() -> Answer + Send + 'static) -> Answer {
    tokio::task::spawn_blocking(work).await.unwrap_or_else(|error| Answer::failed(error.to_string()))
}

/// What the runner does for each kind of trigger. Every part of the runner adds its own.
#[derive(Default)]
pub struct Kinds {
    kinds: HashMap<&'static str, Kind>,
    working: Working,
}

/// How much of what the hub asked for is being carried out. A copy of it is the same one.
#[derive(Clone, Default)]
pub struct Working(Arc<watch::Sender<Count>>);

#[derive(Default)]
struct Count {
    begun: u64,
    ended: u64,
}

impl Working {
    pub fn going(&self) -> u64 {
        let count = self.0.borrow();
        count.begun - count.ended
    }

    /// How much there ever was.
    pub fn begun(&self) -> u64 {
        self.0.borrow().begun
    }

    /// Waits until there ever was more than that.
    pub async fn more_than(&self, begun: u64) {
        let _ = self.0.subscribe().wait_for(|count| count.begun > begun).await;
    }

    /// One thing more, until this is dropped.
    fn begin(&self) -> impl Drop + use<> {
        struct One(Working);
        impl Drop for One {
            fn drop(&mut self) {
                self.0.0.send_modify(|count| count.ended += 1);
            }
        }
        self.0.send_modify(|count| count.begun += 1);
        One(self.clone())
    }
}

struct Kind {
    carry_out: Box<dyn Fn(Trigger) -> BoxFuture<'static, Answer> + Send + Sync>,
    /// Carrying it out tells the hub what came of it, at a path of its own.
    answers_itself: bool,
}

impl Kinds {
    pub fn working(&self) -> Working {
        self.working.clone()
    }

    /// `run` carries out what a trigger of the kind `T` asks for.
    pub fn add<T: Carried, F: Future<Output = Answer> + Send + 'static>(&mut self, run: impl Fn(T) -> F + Send + Sync + 'static) {
        self.insert(false, move |_, carried| run(carried));
    }

    /// The same for one whose `run` tells the hub itself what came of it, by the trigger's id. What it returns is for the
    /// log.
    pub fn add_answering<T: Carried, F: Future<Output = Answer> + Send + 'static>(&mut self, run: impl Fn(Id, T) -> F + Send + Sync + 'static) {
        self.insert(true, run);
    }

    /// The same, where the hub is told also of one that carries nothing that the runner can read. `run` gets nothing then.
    pub fn add_answering_all<T: Carried, F: Future<Output = Answer> + Send + 'static>(&mut self, run: impl Fn(Id, Option<T>) -> F + Send + Sync + 'static) {
        self.put::<T>(true, move |id, carried| run(id, carried.ok()).boxed());
    }

    fn insert<T: Carried, F: Future<Output = Answer> + Send + 'static>(&mut self, answers_itself: bool, run: impl Fn(Id, T) -> F + Send + Sync + 'static) {
        self.put(answers_itself, move |id, carried| match carried {
            Ok(carried) => run(id, carried).boxed(),
            Err(error) => std::future::ready(Answer::unreadable::<T>(error)).boxed(),
        });
    }

    fn put<T: Carried>(&mut self, answers_itself: bool, run: impl Fn(Id, serde_json::Result<T>) -> BoxFuture<'static, Answer> + Send + Sync + 'static) {
        let carry_out = Box::new(move |trigger: Trigger| run(trigger.id.clone(), trigger.read()));
        self.kinds.insert(T::KIND, Kind { carry_out, answers_itself });
    }

    pub fn carry_out(&self, trigger: Trigger) -> BoxFuture<'static, Answer> {
        match self.kinds.get(trigger.kind.as_str()) {
            Some(kind) => (kind.carry_out)(trigger),
            // A newer hub's.
            None => std::future::ready(Answer::failed(format!("unknown trigger type {:?}", trigger.kind))).boxed(),
        }
    }
}

/// A trigger by its kind and its id, and its answer once there is one.
type Taken = ((String, Id), Shared<BoxFuture<'static, Answer>>);

pub struct Triggers {
    kinds: Arc<Kinds>,
    /// The path of the line on which they come. What came of one is told below it.
    path: &'static str,
    hub: Hub,
    log: Log,
    /// The latest ones. One kind may name another's id: what stops a job, the job's.
    taken: VecDeque<Taken>,
    going: JoinSet<()>,
}

impl Triggers {
    pub fn new(kinds: Kinds, path: &'static str, hub: Hub, log: Log) -> Self {
        Self { kinds: Arc::new(kinds), path, hub, log, taken: VecDeque::new(), going: JoinSet::new() }
    }

    /// Carries it out beside the others, and answers it. One that comes again gets the same answer again.
    pub fn take(&mut self, trigger: Trigger) {
        while self.going.try_join_next().is_some() {}
        let name = (trigger.kind.clone(), trigger.id.clone());
        let known = self.taken.iter().find(|(taken, _)| *taken == name).map(|(_, answer)| answer.clone());
        let answer = known.unwrap_or_else(|| {
            let answer = carry_out(Arc::clone(&self.kinds), trigger, self.log.clone()).boxed().shared();
            self.taken.push_back((name.clone(), answer.clone()));
            if self.taken.len() > REMEMBERED {
                self.taken.pop_front();
            }
            answer
        });
        let (hub, line, log) = (self.hub.clone(), self.path, self.log.clone());
        let answers_itself = self.kinds.kinds.get(name.0.as_str()).is_some_and(|kind| kind.answers_itself);
        self.going.spawn(async move {
            let (answer, id) = (answer.await, name.1);
            if answers_itself {
                return;
            }
            let path = format!("{line}/{id}/result");
            if let Err(failure) = ANSWERING.with(|| hub.post(&path, &answer), |_, _| {}).await {
                log.warn("trigger.answer-failed", &[("id", &id), ("error", &failure)]);
            }
        });
    }
}

async fn carry_out(kinds: Arc<Kinds>, trigger: Trigger, log: Log) -> Answer {
    let begun = Instant::now();
    let (kind, id, about) = (trigger.kind.clone(), trigger.id.clone(), trigger.about());
    log.info("trigger.received", &[("id", &id), ("type", &kind), ("about", &about)]);
    let answer = {
        let _one = kinds.working.begin();
        kinds.carry_out(trigger).await
    };
    let ms = begun.elapsed().as_millis();
    let fields: [(&str, &dyn fmt::Display); 4] = [("id", &id), ("type", &kind), ("ms", &ms), ("message", &answer.message)];
    if answer.ok {
        log.info("trigger.done", &fields)
    } else {
        log.warn("trigger.failed", &fields)
    }
    answer
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use serde::Deserialize;
    use serde_json::{Value, json};
    use tilee_rules::triggers::{Export, Tiles};
    use tilee_stand_ins::Reply;

    use super::*;

    #[tokio::test]
    async fn each_is_carried_out_once_and_answered_every_time() {
        #[derive(Serialize, Deserialize)]
        struct Count {
            by: usize,
        }
        impl Carried for Count {
            const KIND: &'static str = "count";
        }
        let (web, hub) = crate::hub::tests::hub(async |_| Reply::ok("{}")).await;
        let count = Arc::new(AtomicUsize::new(0));
        let mut kinds = Kinds::default();
        let counted = Arc::clone(&count);
        kinds.add(move |Count { by }: Count| {
            let counted = Arc::clone(&counted);
            async move {
                tokio::task::yield_now().await;
                Answer::failed(format!("{}", counted.fetch_add(by, Ordering::SeqCst) + by))
            }
        });
        kinds.add_answering(|_, Export {}| std::future::ready(Answer::yes()));
        kinds.add(|Tiles {}| std::future::ready(Answer::yes().with("widget", "clock-2")));
        let mut triggers = Triggers::new(kinds, "/api/workspace/triggers", hub, Log::new(Box::new(drop)));
        let mut ask = |trigger: Value| triggers.take(serde_json::from_value(trigger).unwrap());
        ask(json!({ "id": "a", "type": "count", "by": 2 }));
        ask(json!({ "id": "a", "type": "count", "by": 2 }));
        ask(json!({ "id": "a", "type": "later" }));
        ask(json!({ "id": "b", "type": "count" }));
        ask(json!({ "id": "c", "type": "export" }));
        ask(json!({ "id": "d", "type": "tiles" }));
        while triggers.going.join_next().await.is_some() {}
        assert_eq!(count.load(Ordering::SeqCst), 2);
        let mut answers: Vec<_> = web.asked().iter().map(|asked| (asked.path.clone(), String::from_utf8(asked.body.clone()).unwrap())).collect();
        answers.sort();
        let to = |id: &str, message: &str| (format!("/api/workspace/triggers/{id}/result"), json!({ "ok": false, "message": message }).to_string());
        let unreadable = "the hub asked for \"count\" with something that the runner cannot read: missing field `by`";
        let taken = answers.pop().unwrap();
        assert_eq!(taken, ("/api/workspace/triggers/d/result".into(), json!({ "ok": true, "message": "", "widget": "clock-2" }).to_string()));
        assert_eq!(answers, [to("a", "2"), to("a", "2"), to("a", "unknown trigger type \"later\""), to("b", unreadable)]);
    }
}
