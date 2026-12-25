//! What everybody may know of a server before they sign in: which ways in it has, whether anybody can have an account, and
//! what of all that Tilee can do it has switched on.

use std::collections::BTreeMap;
use std::sync::Arc;

use axum::extract::State;
use axum::response::Json;
use axum::routing::get;
use serde::Serialize;
use tilee_kit::{Answer, Routes, Who};
use tilee_workspaces::{Mode, Workspaces};

use crate::entry::Entry;
use crate::identities::{Identities, Offered};
use crate::joining::{Joining, Registration};

struct Server {
    entry: Arc<Entry>,
    joining: Arc<Joining>,
    identities: Arc<Identities>,
    mode: Mode,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Options {
    /// Somebody here has an e-mail address to sign in with.
    addresses: bool,
    /// The server sends codes by mail.
    codes: bool,
    privacy: bool,
    imprint: bool,
    app_name: String,
    registration: Registration,
    workspace_mode: Mode,
    /// How many more people it takes. Null where nobody can come by themselves, or the server does not say it.
    accounts_left: Option<i64>,
    /// What it has besides, each only where it does. That is said of the server alone, and never whether anybody uses it.
    #[serde(flatten)]
    has: BTreeMap<&'static str, bool>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    providers: Vec<Offered>,
}

/// `/api/signin/options`
pub(crate) fn routes(entry: &Arc<Entry>, joining: &Arc<Joining>, identities: &Arc<Identities>, workspaces: &Workspaces) -> Routes {
    let server = Server { entry: Arc::clone(entry), joining: Arc::clone(joining), identities: Arc::clone(identities), mode: workspaces.making().mode };
    Routes::new().at("/api/signin/options", Who::ANYBODY, get(show).with_state(Arc::new(server)))
}

async fn show(State(this): State<Arc<Server>>) -> Answer<Json<Options>> {
    let Entry { kit, post, texts, .. } = &*this.entry;
    let joining = Arc::clone(&this.joining);
    let (addresses, accounts_left) = kit.look_at_all(move |everyone| Ok((everyone.any_address()?, joining.left(everyone)?))).await?;
    let set = &kit.settings;
    let own = [("pages", set.pages), ("mailboxes", set.mailboxes), ("otherServers", set.other_servers), ("events", kit.events().is_some()), ("terms", texts.terms.is_some())];
    let has = kit.offered().into_iter().chain(own.into_iter().filter_map(|(what, is_on)| is_on.then_some(what)));
    Ok(Json(Options {
        addresses,
        codes: post.is_set_up(),
        privacy: texts.privacy,
        imprint: texts.imprint,
        app_name: set.name.clone(),
        registration: this.joining.registration,
        workspace_mode: this.mode,
        accounts_left,
        has: has.map(|what| (what, true)).collect(),
        providers: this.identities.offered(),
    }))
}
