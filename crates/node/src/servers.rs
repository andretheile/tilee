//! `tilee_servers`: what this server is to other ones.
//!
//! Every call may read or write its file, so each one answers with a promise. They run one after the other.

use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};

use napi::bindgen_prelude::{AsyncTask, Result};
use napi_derive::napi;
use serde::Serialize;
use serde_json::{Value, json};
use tilee_servers as servers;

use crate::work::{Told, failed, from_js, now, told};

#[napi]
pub struct Servers(Arc<Mutex<servers::Servers>>);

impl Servers {
    fn told<T: Serialize>(&self, work: impl FnOnce(&mut servers::Servers) -> servers::Result<T> + Send + 'static) -> AsyncTask<Told> {
        let servers = Arc::clone(&self.0);
        // A call that panicked left its transaction undone and nothing half said, so the next one can go on.
        told(move || work(&mut servers.lock().unwrap_or_else(PoisonError::into_inner)))
    }

    /// For what a person asked for, which may be refused: `{ done }`, or `{ refused }` with the reason.
    fn decide<T: Serialize>(&self, work: impl FnOnce(&mut servers::Servers) -> servers::Result<T> + Send + 'static) -> AsyncTask<Told> {
        self.told(|servers| match work(servers) {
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
        let options = servers::Options { folder: Path::new(&folder), name: &name, build: from_js(build)?, clock: Box::new(now) };
        Ok(Self(Arc::new(Mutex::new(servers::Servers::open(options).map_err(failed)?))))
    }

    #[napi]
    pub fn card(&self) -> AsyncTask<Told> {
        self.told(|servers| Ok(servers.card()))
    }

    #[napi]
    pub fn receive(&self, headers: Value, body: String) -> Result<AsyncTask<Told>> {
        let headers = from_js(headers)?;
        Ok(self.told(move |servers| servers.receive(&headers, body)))
    }

    #[napi]
    pub fn reply(&self, question: String, fact: Value) -> Result<AsyncTask<Told>> {
        parsed!(question: servers::keys::Random);
        let fact = from_js(fact)?;
        Ok(self.told(move |servers| servers.reply(&question, fact)))
    }

    #[napi]
    pub fn due(&self) -> AsyncTask<Told> {
        self.told(servers::Servers::due)
    }

    #[napi]
    pub fn sent(&self, id: String, answer: Value) -> Result<AsyncTask<Told>> {
        parsed!(id: servers::keys::Random);
        let answer: Option<servers::Answer> = from_js(answer)?;
        Ok(self.told(move |servers| servers.sent(&id, answer.as_ref())))
    }

    #[napi]
    pub fn meet(&self, server: String) -> Result<AsyncTask<Told>> {
        parsed!(server: servers::ServerName);
        Ok(self.told(move |servers| servers.meet(&server)))
    }

    #[napi]
    pub fn standing(&self, server: String) -> Result<AsyncTask<Told>> {
        parsed!(server: servers::ServerName);
        Ok(self.told(move |servers| servers.standing(&server)))
    }

    #[napi]
    pub fn propose(&self, wish: Value) -> Result<AsyncTask<Told>> {
        let wish = from_js(wish)?;
        Ok(self.decide(move |servers| servers.propose(wish)))
    }

    #[napi]
    pub fn proposed(&self, session: String, owner: String, code: String) -> Result<AsyncTask<Told>> {
        parsed!(code: servers::keys::Random);
        Ok(self.told(move |servers| Ok(servers.proposed(&session, &owner, &code).map(str::to_owned))))
    }

    #[napi]
    pub fn confirm(&self, session: String, owner: String, code: String, titles: Value) -> Result<AsyncTask<Told>> {
        parsed!(code: servers::keys::Random);
        let titles = from_js(titles)?;
        Ok(self.decide(move |servers| servers.confirm(&session, &owner, &code, &titles)))
    }

    #[napi]
    pub fn given(&self, owner: String) -> AsyncTask<Told> {
        self.told(move |servers| servers.given(&owner))
    }

    #[napi]
    pub fn stop(&self, owner: String, share: String) -> Result<AsyncTask<Told>> {
        parsed!(share: servers::keys::Random);
        Ok(self.decide(move |servers| servers.stop(&owner, &share)))
    }

    #[napi]
    pub fn tile_gone(&self, owner: String, widget: String) -> AsyncTask<Told> {
        self.told(move |servers| servers.tile_gone(&owner, &widget))
    }

    #[napi]
    pub fn tile_changed(&self, owner: String, widget: String) -> AsyncTask<Told> {
        self.told(move |servers| servers.tile_changed(&owner, &widget))
    }

    #[napi]
    pub fn received(&self, person: String) -> AsyncTask<Told> {
        self.told(move |servers| servers.received(&person))
    }

    #[napi]
    pub fn look(&self, person: String, server: String, handle: String, widget: String) -> Result<AsyncTask<Told>> {
        parsed!(server: servers::ServerName);
        Ok(self.told(move |servers| servers.look(&person, &server, &handle, &widget)))
    }

    #[napi]
    pub fn page(&self, person: String, server: String, share: String) -> Result<AsyncTask<Told>> {
        parsed!(server: servers::ServerName, share: servers::keys::Random);
        Ok(self.told(move |servers| servers.page(&person, &server, &share)))
    }

    #[napi]
    pub fn data(&self, person: String, server: String, share: String) -> Result<AsyncTask<Told>> {
        parsed!(server: servers::ServerName, share: servers::keys::Random);
        Ok(self.told(move |servers| servers.data(&person, &server, &share)))
    }

    #[napi]
    pub fn accept(&self, person: Value, server: String, share: String) -> Result<AsyncTask<Told>> {
        parsed!(server: servers::ServerName, share: servers::keys::Random);
        let person = from_js(person)?;
        Ok(self.decide(move |servers| servers.accept(&person, &server, &share)))
    }

    #[napi]
    pub fn leave(&self, person: String, server: String, share: String) -> Result<AsyncTask<Told>> {
        parsed!(server: servers::ServerName, share: servers::keys::Random);
        Ok(self.decide(move |servers| servers.leave(&person, &server, &share)))
    }

    #[napi]
    pub fn forget_account(&self, id: String) -> AsyncTask<Told> {
        self.told(move |servers| servers.forget_account(&id))
    }

    #[napi]
    pub fn set_releases(&self, list: String) -> AsyncTask<Told> {
        self.told(move |servers| servers.set_releases(&list))
    }

    #[napi]
    pub fn sweep(&self) -> AsyncTask<Told> {
        self.told(servers::Servers::sweep)
    }

    #[napi]
    pub fn known(&self) -> AsyncTask<Told> {
        self.told(|servers| servers.known())
    }

    #[napi]
    pub fn trust(&self, server: String) -> Result<AsyncTask<Told>> {
        parsed!(server: servers::ServerName);
        Ok(self.told(move |servers| servers.trust(&server)))
    }

    #[napi]
    pub fn block(&self, server: String) -> Result<AsyncTask<Told>> {
        parsed!(server: servers::ServerName);
        Ok(self.told(move |servers| servers.block(&server)))
    }

    #[napi]
    pub fn unblock(&self, server: String) -> Result<AsyncTask<Told>> {
        parsed!(server: servers::ServerName);
        Ok(self.told(move |servers| servers.unblock(&server)))
    }

    #[napi]
    pub fn key_id(&self) -> AsyncTask<Told> {
        self.told(|servers| Ok::<_, servers::Error>(servers.key_id()))
    }

    #[napi]
    pub fn renew_key(&self) -> AsyncTask<Told> {
        self.told(servers::Servers::renew_key)
    }
}
