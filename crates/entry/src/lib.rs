//! How people get into Tilee. Whatever way somebody comes, it ends in one place, which begins their session
//! (`Entry::begin_session`).

mod address;
mod administration;
mod codes;
mod confirmations;
mod deletion;
mod entry;
mod first_visit;
mod identities;
mod invitations;
mod joining;
mod keys;
mod me;
mod new_password;
mod notices;
mod once;
mod operating;
mod options;
mod page_accounts;
mod passkeys;
mod passwords;
mod server_ai;
mod sign_up;
mod start;
mod store;
mod suspensions;
mod texts;

use std::sync::Arc;

use tilee_boards::Boards;
use tilee_channels::Channels;
use tilee_chat::Chat;
use tilee_day::Day;
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Kit, Routes};
use tilee_mail::Post;
use tilee_model::Models;
use tilee_net::Net;
use tilee_workspaces::Workspaces;

use codes::Codes;
use confirmations::Confirmations;
use entry::Entry;
use joining::{Joining, Registration};
use passwords::Passwords;

pub use joining::add_person;
pub use operating::commands;

/// What a hub has that an account needs.
#[derive(Clone, Copy)]
pub struct On<'a> {
    pub kit: &'a Arc<Kit>,
    /// The way out to other machines.
    pub net: &'a Net,
    pub post: &'a Post,
    pub channels: &'a Channels,
    pub workspaces: &'a Workspaces,
    pub boards: &'a Boards,
    /// The AI models that the server may have itself.
    pub models: &'a Models,
    pub chat: &'a Chat,
    pub day: &'a Day,
}

/// Whether anybody may make themselves an account on this server.
pub fn takes_anybody(env: &Env) -> Result<bool, Wrong> {
    Ok(Registration::read(env)? == Registration::Open)
}

/// Everything that a hub has for who is signed in, and for getting in. A hub without accounts has the first alone.
///
/// This is called in the hub's runtime, as some of its work begins at once.
pub fn routes(env: &Env, on: On<'_>) -> Result<Routes, Wrong> {
    let On { kit, net, post, channels, workspaces, boards, models, chat, day } = on;
    let (shown, texts) = if kit.settings.is_local() { Default::default() } else { texts::read(env)? };
    let entry = Arc::new(Entry::new(Arc::clone(kit), post.clone(), texts, models.clone())?);
    let me = me::routes(&entry, day);
    if kit.settings.is_local() {
        return Ok(me);
    }
    let confirmations = Arc::new(Confirmations::new(&kit.settings));
    let (passwords, joining) = (Passwords::new(&entry, &confirmations), Joining::new(&entry, workspaces, env)?);
    let (identities, with_providers) = identities::routes(&entry, &joining, &confirmations, env, net)?;
    let codes = Codes::new(&entry, &joining);
    let routes = me
        .and(shown)
        .and(passwords.routes())
        .and(passkeys::routes(&entry, env)?)
        .and(with_providers)
        .and(codes.routes())
        .and(new_password::routes(&entry, &passwords, &codes))
        .and(address::routes(&entry, &codes))
        .and(sign_up::routes(&entry, &passwords, &codes, &identities, &joining, boards))
        .and(invitations::routes(&entry, &codes, &joining, workspaces))
        .and(options::routes(&entry, &joining, &identities, workspaces))
        .and(first_visit::routes(&entry, workspaces, chat))
        .and(page_accounts::routes(&entry, &joining, env)?)
        .and(administration::routes(&entry, &joining, workspaces, chat))
        .and(server_ai::routes(&entry));
    start::begin(&entry, joining.registration);
    notices::begin(&entry, channels);
    deletion::begin(&entry, workspaces, chat);
    suspensions::begin(&entry);
    kit.confirms_with(move |asks, password, place| Arc::clone(&passwords).confirm(asks, password, place));
    Ok(routes)
}
