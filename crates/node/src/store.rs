use std::sync::{Arc, Mutex, PoisonError};

use napi::bindgen_prelude::*;
use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi_derive::napi;
use tilee_storage::{Asked, Time};

/// What every account has (`crates/storage`). Questions, options and what is said are JSON, as a service that
/// answers them over the network would take and give them. Each question has a number of the asker's, and
/// `answered` is called with that and the answer: an error, or what is said with the contents beside it.
/// The calls come in the order of the answers, which promises of Node's own would not keep.
#[napi]
pub struct Store {
    store: tilee_storage::Store,
    /// None once the store is closed. While it is there, it keeps the process going.
    answered: Mutex<Option<Arc<Answered>>>,
}

type Answer = FnArgs<(f64, Option<String>, Option<String>, Option<String>)>;
type Answered = ThreadsafeFunction<Answer, (), Answer, Status, false>;

#[napi(object)]
pub struct Person {
    pub id: String,
    pub handle: String,
}

#[napi]
impl Store {
    #[napi(constructor)]
    pub fn new(data_dir: String, options: String, answered: Answered) -> Result<Self> {
        let options = serde_json::from_str(&options).map_err(|error| Error::from_reason(error.to_string()))?;
        Ok(Self { store: tilee_storage::Store::new(data_dir, &options), answered: Mutex::new(Some(Arc::new(answered))) })
    }

    #[napi]
    pub fn ask(&self, number: f64, account: String, stands: bool, now: i64, question: String, contents: Option<String>) -> Result<()> {
        let to = self.to(number)?;
        self.store.ask(Asked { account, stands, now: Time(now), question, contents }, move |answer| to.answer(answer.map(|answer| (answer.said, answer.contents))));
        Ok(())
    }

    #[napi]
    pub fn sweep(&self, number: f64, now: i64) -> Result<()> {
        let to = self.to(number)?;
        self.store.sweep(Time(now), move |swept| to.say(swept));
        Ok(())
    }

    #[napi]
    pub fn underway(&self, number: f64, now: i64) -> Result<()> {
        let to = self.to(number)?;
        self.store.underway(Time(now), move |runs| to.say(runs));
        Ok(())
    }

    #[napi]
    pub fn due(&self, number: f64, kind: String, until: i64, now: i64) -> Result<()> {
        let to = self.to(number)?;
        self.store.due(kind, Time(until), Time(now), move |due| to.say(due));
        Ok(())
    }

    #[napi]
    pub fn forget_person(&self, number: f64, person: Person, accounts: Vec<String>, everywhere: bool, now: i64) -> Result<()> {
        let to = self.to(number)?;
        let person = tilee_storage::Person { id: person.id, handle: person.handle };
        self.store.forget_person(person, accounts, everywhere, Time(now), move |forgotten| to.say(forgotten));
        Ok(())
    }

    #[napi]
    pub fn close(&self, number: f64) -> Result<()> {
        let to = self.to(number)?;
        *self.answered.lock().unwrap_or_else(PoisonError::into_inner) = None;
        self.store.close(move |closed| to.say(closed));
        Ok(())
    }

    fn to(&self, number: f64) -> Result<To> {
        let answered = self.answered.lock().unwrap_or_else(PoisonError::into_inner).clone();
        answered.map(|answered| To { number, answered }).ok_or_else(|| Error::from_reason(tilee_storage::Error::Closed.to_string()))
    }
}

/// Where the answer to a question goes, from whatever thread.
struct To {
    number: f64,
    answered: Arc<Answered>,
}

impl To {
    fn answer(self, answer: tilee_storage::Result<(String, Option<String>)>) {
        let (error, said, contents) = match answer {
            Ok((said, contents)) => (None, Some(said), contents),
            Err(error) => (Some(error.to_string()), None, None),
        };
        self.answered.call((self.number, error, said, contents).into(), ThreadsafeFunctionCallMode::NonBlocking);
    }

    fn say(self, answer: tilee_storage::Result<impl serde::Serialize>) {
        self.answer(answer.and_then(|answer| Ok((serde_json::to_string(&answer)?, None))));
    }
}
