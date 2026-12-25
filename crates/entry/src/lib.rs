//! How people get into Tilee. Whatever way somebody comes, it ends in one place, which begins their session
//! (`Entry::begin_session`).

mod address;
mod codes;
mod confirmations;
mod entry;
mod identities;
mod invitations;
mod joining;
mod keys;
mod me;
mod new_password;
mod once;
mod passkeys;
mod passwords;
mod sign_up;
mod texts;

use std::sync::Arc;

use axum::routing::get;
use tilee_boards::Boards;
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Commands, Kit, Routes, Who};
use tilee_mail::Post;
use tilee_net::Net;
use tilee_workspaces::Workspaces;

use codes::Codes;
use confirmations::Confirmations;
use entry::Entry;
use joining::Joining;
use passwords::Passwords;

/// Everything that a hub has for who is signed in, and for getting in. A hub without accounts has the first alone.
///
/// This is called in the hub's runtime, as some of its work begins at once.
pub fn routes(kit: &Arc<Kit>, env: &Env, net: &Net, post: &Post, workspaces: &Workspaces, boards: &Boards) -> Result<Routes, Wrong> {
    let (texts, terms) = if kit.settings.is_local() { (Routes::new(), None) } else { texts::read(env)? };
    let entry = Arc::new(Entry::new(Arc::clone(kit), post.clone(), terms)?);
    let me = Routes::new().at("/api/me", Who::PERSON, get(Entry::show_me).with_state(Arc::clone(&entry)));
    if kit.settings.is_local() {
        return Ok(me);
    }
    let confirmations = Arc::new(Confirmations::new(&kit.settings));
    let (passwords, joining) = (Passwords::new(&entry, &confirmations), Joining::new(&entry, workspaces, env)?);
    let (identities, with_providers) = identities::routes(&entry, &joining, &confirmations, env, net)?;
    let codes = Codes::new(&entry, &joining);
    let routes = me
        .and(texts)
        .and(passwords.routes())
        .and(passkeys::routes(&entry, env)?)
        .and(with_providers)
        .and(codes.routes())
        .and(new_password::routes(&entry, &passwords, &codes))
        .and(address::routes(&entry, &codes))
        .and(sign_up::routes(&entry, &passwords, &codes, &identities, &joining, boards))
        .and(invitations::routes(&entry, &codes, &joining, workspaces));
    kit.confirms_with(move |asks, password, place| Arc::clone(&passwords).confirm(asks, password, place));
    Ok(routes)
}

/// What an operator can do about accounts on the server itself.
pub fn commands() -> Commands {
    Commands::new().at(
        "invite [--handle <handle> [--take-listed]] [--note <text>]",
        "Print a one-time invite link, valid for 7 days. With --handle the invited person gets exactly that handle; --note says whom it is for, for the \
         administrators' list in the page. Needs a place left (MAX_WORKSPACES); refused while REGISTRATION=closed. A handle that a provisioner's report lists as a \
         workspace, and nothing else holds, is taken only with --take-listed: when that workspace is this person's (after restoring the hub's data from a backup \
         older than it).",
        invitations::command,
    )
}
