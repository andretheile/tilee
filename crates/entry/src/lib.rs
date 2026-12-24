//! How people get into Tilee. Whatever way somebody comes, it ends in one place, which begins their session
//! (`Entry::begin_session`).

mod entry;
mod mail;
mod me;
mod passkeys;
mod passwords;
mod texts;

use std::sync::Arc;

use axum::routing::get;
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Kit, Routes, Who};

use entry::Entry;
use passwords::Passwords;

pub use mail::Post;

/// Everything that a hub has for who is signed in, and for getting in. A hub without accounts has the first alone.
///
/// `post` is what writes to people, on a server that sends mail. This is called in the hub's runtime, as some of its work
/// begins at once.
pub fn routes(kit: &Arc<Kit>, env: &Env, post: Option<Arc<dyn Post>>) -> Result<Routes, Wrong> {
    let (texts, terms) = if kit.settings.is_local() { (Routes::new(), None) } else { texts::read(env)? };
    let entry = Arc::new(Entry::new(Arc::clone(kit), post, terms)?);
    let me = Routes::new().at("/api/me", Who::PERSON, get(Entry::show_me).with_state(Arc::clone(&entry)));
    if kit.settings.is_local() {
        return Ok(me);
    }
    let passwords = Passwords::new(&entry);
    let routes = me.and(texts).and(passwords.routes()).and(passkeys::routes(&entry, env)?);
    kit.confirms_with(move |asks, password, place| Arc::clone(&passwords).confirm(asks, password, place));
    Ok(routes)
}
