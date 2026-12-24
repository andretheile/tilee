//! How people get into Tilee. Whatever way somebody comes, it ends in one place, which begins their session
//! (`Entry::begin_session`).

mod address;
mod codes;
mod entry;
mod me;
mod new_password;
mod passkeys;
mod passwords;
mod texts;

use std::sync::Arc;

use axum::routing::get;
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Kit, Routes, Who};
use tilee_mail::Post;

use codes::Codes;
use entry::Entry;
use passwords::Passwords;

pub use new_password::NewPassword;

/// Everything that a hub has for who is signed in, and for getting in. A hub without accounts has the first alone.
///
/// This is called in the hub's runtime, as some of its work begins at once.
pub fn routes(kit: &Arc<Kit>, env: &Env, post: &Post) -> Result<Routes, Wrong> {
    let (texts, terms) = if kit.settings.is_local() { (Routes::new(), None) } else { texts::read(env)? };
    let entry = Arc::new(Entry::new(Arc::clone(kit), post.clone(), terms)?);
    let me = Routes::new().at("/api/me", Who::PERSON, get(Entry::show_me).with_state(Arc::clone(&entry)));
    if kit.settings.is_local() {
        return Ok(me);
    }
    let (passwords, codes) = (Passwords::new(&entry), Codes::new(&entry));
    let routes = me
        .and(texts)
        .and(passwords.routes())
        .and(passkeys::routes(&entry, env)?)
        .and(codes.routes())
        .and(new_password::routes(&entry, &passwords, &codes))
        .and(address::routes(&entry, &codes));
    kit.confirms_with(move |asks, password, place| Arc::clone(&passwords).confirm(asks, password, place));
    Ok(routes)
}
