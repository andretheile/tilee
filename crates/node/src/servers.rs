//! `tilee_servers`: what this server is to other ones.
//!
//! Every call may read or write its file, so each one answers with a promise. They run one after the other.

use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use napi::bindgen_prelude::{AsyncTask, Error, Result, Unknown};
use napi::{Env, ScopedTask};
use napi_derive::napi;
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use tilee_servers as servers;

#[napi]
pub struct Servers(Arc<Mutex<servers::Servers>>);

type Work = Box<dyn FnOnce(&mut servers::Servers) -> Result<Value> + Send>;

/// One call, away from the hub's main loop.
pub struct Call {
    servers: Arc<Mutex<servers::Servers>>,
    work: Option<Work>,
}

impl<'task> ScopedTask<'task> for Call {
    type Output = Value;
    type JsValue = Unknown<'task>;

    fn compute(&mut self) -> Result<Value> {
        // A call that panicked left its transaction undone and nothing half said, so the next one can go on.
        let mut servers = self.servers.lock().unwrap_or_else(PoisonError::into_inner);
        self.work.take().map_or(Ok(Value::Null), |work| work(&mut servers))
    }

    fn resolve(&mut self, env: &'task Env, answer: Value) -> Result<Unknown<'task>> {
        env.to_js_value(&answer)
    }
}

fn failed(error: impl std::fmt::Display) -> Error {
    Error::from_reason(error.to_string())
}

fn from_js<T: DeserializeOwned>(value: Value) -> Result<T> {
    serde_json::from_value(value).map_err(failed)
}

impl Servers {
    fn call<T: Serialize>(&self, work: impl FnOnce(&mut servers::Servers) -> servers::Result<T> + Send + 'static) -> AsyncTask<Call> {
        let work: Work = Box::new(move |servers| serde_json::to_value(work(servers).map_err(failed)?).map_err(failed));
        AsyncTask::new(Call { servers: Arc::clone(&self.0), work: Some(work) })
    }

    /// For what a person asked for, which may be refused: `{ done }`, or `{ refused }` with the reason.
    fn decide<T: Serialize>(&self, work: impl FnOnce(&mut servers::Servers) -> servers::Result<T> + Send + 'static) -> AsyncTask<Call> {
        self.call(|servers| match work(servers) {
            Ok(done) => Ok(json!({ "done": done })),
            Err(servers::Error::No(no)) => Ok(json!({ "refused": no })),
            Err(error) => Err(error),
        })
    }
}

/// A name or an id that this server wrote itself or has checked before.
macro_rules! parsed {
    ($($name:ident: $kind:ty),+) => { $(let $name = <$kind>::try_from($name).map_err(failed)?;)+ };
}

#[napi]
impl Servers {
    /// Opens the key and the file in the hub's data folder, and makes them the first time.
    #[napi(factory)]
    pub fn open(folder: String, name: String, build: Value) -> Result<Self> {
        let clock = || SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| i64::try_from(since.as_millis()).unwrap_or(i64::MAX));
        let options = servers::Options { folder: Path::new(&folder), name: &name, build: from_js(build)?, clock: Box::new(clock) };
        Ok(Self(Arc::new(Mutex::new(servers::Servers::open(options).map_err(failed)?))))
    }

    #[napi]
    pub fn card(&self) -> AsyncTask<Call> {
        self.call(|servers| Ok(servers.card()))
    }

    #[napi]
    pub fn receive(&self, headers: Value, body: String) -> Result<AsyncTask<Call>> {
        let headers = from_js(headers)?;
        Ok(self.call(move |servers| servers.receive(&headers, body)))
    }

    #[napi]
    pub fn reply(&self, question: String, fact: Value) -> Result<AsyncTask<Call>> {
        parsed!(question: servers::keys::Random);
        let fact = from_js(fact)?;
        Ok(self.call(move |servers| servers.reply(&question, fact)))
    }

    #[napi]
    pub fn due(&self) -> AsyncTask<Call> {
        self.call(servers::Servers::due)
    }

    #[napi]
    pub fn sent(&self, id: String, answer: Value) -> Result<AsyncTask<Call>> {
        parsed!(id: servers::keys::Random);
        let answer: Option<servers::Answer> = from_js(answer)?;
        Ok(self.call(move |servers| servers.sent(&id, answer.as_ref())))
    }

    #[napi]
    pub fn meet(&self, server: String) -> Result<AsyncTask<Call>> {
        parsed!(server: servers::ServerName);
        Ok(self.call(move |servers| servers.meet(&server)))
    }

    #[napi]
    pub fn standing(&self, server: String) -> Result<AsyncTask<Call>> {
        parsed!(server: servers::ServerName);
        Ok(self.call(move |servers| servers.standing(&server)))
    }

    #[napi]
    pub fn propose(&self, wish: Value) -> Result<AsyncTask<Call>> {
        let wish = from_js(wish)?;
        Ok(self.decide(move |servers| servers.propose(wish)))
    }

    #[napi]
    pub fn proposed(&self, session: String, owner: String, code: String) -> Result<AsyncTask<Call>> {
        parsed!(code: servers::keys::Random);
        Ok(self.call(move |servers| Ok(servers.proposed(&session, &owner, &code).map(str::to_owned))))
    }

    #[napi]
    pub fn confirm(&self, session: String, owner: String, code: String, titles: Value) -> Result<AsyncTask<Call>> {
        parsed!(code: servers::keys::Random);
        let titles = from_js(titles)?;
        Ok(self.decide(move |servers| servers.confirm(&session, &owner, &code, &titles)))
    }

    #[napi]
    pub fn given(&self, owner: String) -> AsyncTask<Call> {
        self.call(move |servers| servers.given(&owner))
    }

    #[napi]
    pub fn stop(&self, owner: String, share: String) -> Result<AsyncTask<Call>> {
        parsed!(share: servers::keys::Random);
        Ok(self.decide(move |servers| servers.stop(&owner, &share)))
    }

    #[napi]
    pub fn tile_gone(&self, owner: String, widget: String) -> AsyncTask<Call> {
        self.call(move |servers| servers.tile_gone(&owner, &widget))
    }

    #[napi]
    pub fn tile_changed(&self, owner: String, widget: String) -> AsyncTask<Call> {
        self.call(move |servers| servers.tile_changed(&owner, &widget))
    }

    #[napi]
    pub fn received(&self, person: String) -> AsyncTask<Call> {
        self.call(move |servers| servers.received(&person))
    }

    #[napi]
    pub fn look(&self, person: String, server: String, handle: String, widget: String) -> Result<AsyncTask<Call>> {
        parsed!(server: servers::ServerName);
        Ok(self.call(move |servers| servers.look(&person, &server, &handle, &widget)))
    }

    #[napi]
    pub fn page(&self, person: String, server: String, share: String) -> Result<AsyncTask<Call>> {
        parsed!(server: servers::ServerName, share: servers::keys::Random);
        Ok(self.call(move |servers| servers.page(&person, &server, &share)))
    }

    #[napi]
    pub fn data(&self, person: String, server: String, share: String) -> Result<AsyncTask<Call>> {
        parsed!(server: servers::ServerName, share: servers::keys::Random);
        Ok(self.call(move |servers| servers.data(&person, &server, &share)))
    }

    #[napi]
    pub fn accept(&self, person: Value, server: String, share: String) -> Result<AsyncTask<Call>> {
        parsed!(server: servers::ServerName, share: servers::keys::Random);
        let person = from_js(person)?;
        Ok(self.decide(move |servers| servers.accept(&person, &server, &share)))
    }

    #[napi]
    pub fn leave(&self, person: String, server: String, share: String) -> Result<AsyncTask<Call>> {
        parsed!(server: servers::ServerName, share: servers::keys::Random);
        Ok(self.decide(move |servers| servers.leave(&person, &server, &share)))
    }

    #[napi]
    pub fn forget_account(&self, id: String) -> AsyncTask<Call> {
        self.call(move |servers| servers.forget_account(&id))
    }

    #[napi]
    pub fn set_releases(&self, list: String) -> AsyncTask<Call> {
        self.call(move |servers| servers.set_releases(&list))
    }

    #[napi]
    pub fn sweep(&self) -> AsyncTask<Call> {
        self.call(servers::Servers::sweep)
    }

    #[napi]
    pub fn known(&self) -> AsyncTask<Call> {
        self.call(|servers| servers.known())
    }

    #[napi]
    pub fn trust(&self, server: String) -> Result<AsyncTask<Call>> {
        parsed!(server: servers::ServerName);
        Ok(self.call(move |servers| servers.trust(&server)))
    }

    #[napi]
    pub fn block(&self, server: String) -> Result<AsyncTask<Call>> {
        parsed!(server: servers::ServerName);
        Ok(self.call(move |servers| servers.block(&server)))
    }

    #[napi]
    pub fn unblock(&self, server: String) -> Result<AsyncTask<Call>> {
        parsed!(server: servers::ServerName);
        Ok(self.call(move |servers| servers.unblock(&server)))
    }

    #[napi]
    pub fn renew_key(&self) -> AsyncTask<Call> {
        self.call(servers::Servers::renew_key)
    }
}
