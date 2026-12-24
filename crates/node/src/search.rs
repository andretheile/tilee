//! Finding by meaning (`crates/search`).

use std::sync::Arc;

use napi::bindgen_prelude::{AsyncTask, Float32Array, Object, Result};
use napi::{Env, Error, Status};
use napi_derive::napi;
use tilee_search::{LENGTH, Rule};

use crate::work::{Work, off_the_loop, on_a_thread};

/// The version of the preparation of a text (`tilee_search::PREPARATION`).
#[napi]
pub const PREPARATION: &str = tilee_search::PREPARATION;

#[napi(object)]
pub struct Prepared {
    pub text: String,
    pub hash: String,
}

/// The text of a tile that gets a vector.
#[napi]
pub fn prepare_text(env: &Env, name: String, title: String, description: String, page: String) -> Result<Object<'_>> {
    on_a_thread(env, move || {
        let prepared = tilee_search::prepare(&name, &title, &description, &page);
        Ok(Prepared { text: prepared.text, hash: prepared.hash })
    })
}

/// The texts that say how high a request scores against anything.
#[napi]
pub fn reference_texts() -> Vec<String> {
    tilee_search::reference()
}

/// A search reads a set as it was when it was asked, while more is added to it.
#[napi]
pub struct Vectors(Arc<tilee_search::Vectors>);

#[napi(object)]
pub struct Found {
    pub name: String,
    pub score: f64,
}

#[napi(object)]
pub struct Compared {
    pub own: Vec<Found>,
    pub library: Vec<Found>,
    pub rest: f64,
}

#[napi]
impl Vectors {
    #[napi(constructor)]
    #[allow(clippy::new_without_default)]
    pub fn new() -> Self {
        Self(Arc::default())
    }

    #[napi]
    pub fn add(&mut self, name: String, stored: &[u8]) -> bool {
        Arc::make_mut(&mut self.0).add(&name, stored)
    }
}

/// Everything in `own` with its score, and what of `library` answers the request.
#[napi]
pub fn compare(request: Float32Array, own: &Vectors, library: &Vectors, reference: &Vectors, floor: f64, margin: f64) -> Result<AsyncTask<Work<Compared>>> {
    let request: [f32; LENGTH] = request.as_ref().try_into().map_err(|_| Error::new(Status::InvalidArg, format!("a request has {LENGTH} numbers")))?;
    let (own, library, reference) = (own.0.clone(), library.0.clone(), reference.0.clone());
    Ok(off_the_loop(move || {
        let rest = reference.middle(&request);
        let library = library.answers(&request, Rule { floor, margin }, rest);
        Ok(Compared { own: found(own.score(&request)), library: found(library), rest })
    }))
}

fn found(found: Vec<tilee_search::Found>) -> Vec<Found> {
    found.into_iter().map(|found| Found { name: found.name, score: found.score }).collect()
}
