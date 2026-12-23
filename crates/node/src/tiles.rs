use napi::bindgen_prelude::*;
use napi_derive::napi;
use tilee_storage::{Asked, Time};

/// What the tiles hold (`crates/storage`). Questions, options and what is said are JSON, as a service that
/// answers them over the network would take and give them.
#[napi]
pub struct Tiles(tilee_storage::Tiles);

#[napi(object)]
pub struct Answer {
    pub said: String,
    pub contents: Option<String>,
}

#[napi(object)]
pub struct Person {
    pub id: String,
    pub handle: String,
}

#[napi]
impl Tiles {
    #[napi(constructor)]
    pub fn new(data_dir: String, options: String) -> Result<Self> {
        let options = serde_json::from_str(&options).map_err(|error| Error::from_reason(error.to_string()))?;
        Ok(Self(tilee_storage::Tiles::new(data_dir, &options)))
    }

    #[napi]
    pub fn ask<'env>(&self, env: &'env Env, account: String, stands: bool, now: i64, question: String, contents: Option<String>) -> Result<Object<'env>> {
        let asked = Asked { account, stands, now: Time(now), question, contents };
        promise(env, |done| {
            self.0.ask(asked, |answer| {
                done(answer.map(|answer| Answer { said: answer.said, contents: answer.contents }));
            });
        })
    }

    #[napi]
    pub fn sweep<'env>(&self, env: &'env Env, now: i64) -> Result<Object<'env>> {
        promise(env, |done| self.0.sweep(Time(now), |swept| done(json(swept))))
    }

    #[napi]
    pub fn forget_person<'env>(&self, env: &'env Env, person: Person, accounts: Vec<String>, everywhere: bool, now: i64) -> Result<Object<'env>> {
        let person = tilee_storage::Person { id: person.id, handle: person.handle };
        promise(env, |done| self.0.forget_person(person, accounts, everywhere, Time(now), |forgotten| done(json(forgotten))))
    }

    #[napi]
    pub fn close<'env>(&self, env: &'env Env) -> Result<Object<'env>> {
        promise(env, |done| self.0.close(done))
    }
}

type Done<T> = Box<dyn FnOnce(tilee_storage::Result<T>) + Send>;

/// The promise of what `start` gives to its argument, from whatever thread.
fn promise<T: ToNapiValue + Send + 'static>(env: &Env, start: impl FnOnce(Done<T>)) -> Result<Object<'_>> {
    let (deferred, promise) = env.create_deferred()?;
    start(Box::new(move |answer| match answer {
        Ok(answer) => deferred.resolve(move |_| Ok(answer)),
        Err(error) => deferred.reject(Error::from_reason(error.to_string())),
    }));
    Ok(promise)
}

fn json(answer: tilee_storage::Result<impl serde::Serialize>) -> tilee_storage::Result<String> {
    Ok(serde_json::to_string(&answer?)?)
}
