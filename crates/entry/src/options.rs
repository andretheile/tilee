//! What everybody may know of a server before they sign in: which ways in it has, whether anybody can have an account, and
//! what of all that Tilee can do it has switched on.

use std::sync::Arc;

use axum::extract::State;
use axum::response::Json;
use schemars::JsonSchema;
use serde::Serialize;
use tilee_kit::typed::get;
use tilee_kit::{Answer, Routes, Who};
use tilee_workspaces::{Mode, Workspaces};

use crate::entry::Entry;
use crate::identities::{Identities, Offered};
use crate::joining::{Joining, Registration};
use crate::store::ways_in;

struct Server {
    entry: Arc<Entry>,
    joining: Arc<Joining>,
    identities: Arc<Identities>,
    mode: Mode,
}

/// The server, as whoever is about to sign in gets to know it.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "SigninOptions")]
struct Options {
    /// Somebody here has an e-mail address to sign in with.
    addresses: bool,
    /// The server sends codes by mail.
    codes: bool,
    /// It has a privacy notice, and an imprint.
    privacy: bool,
    imprint: bool,
    app_name: String,
    registration: Registration,
    workspace_mode: Mode,
    /// How many more people it takes. Null where nobody can come by themselves, or the server does not say it.
    accounts_left: Option<i64>,
    #[serde(flatten)]
    has: Has,
    /// The identity providers that one can sign in with, in the order in which the page offers them.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    providers: Vec<Offered>,
}

/// Defines what a server may have besides: each is said only where it has it, and never whether anybody uses it.
macro_rules! has {
    ($($(#[$about:meta])* $what:ident),+ $(,)?) => {
        #[derive(Serialize, JsonSchema)]
        #[serde(rename_all = "camelCase")]
        struct Has {
            $($(#[$about])*
            #[serde(skip_serializing_if = "std::ops::Not::not")]
            #[schemars(extend("const" = true))]
            $what: bool,)+
        }
    };
}

has! {
    /// People let apps of their own in.
    apps,
    /// It notifies devices.
    devices,
    /// A monitoring program can read what happens on it.
    events,
    /// It proposes tiles to the gallery.
    gallery_proposals,
    mailboxes,
    /// Tiles can be shared with people on other servers.
    other_servers,
    pages,
    passkeys,
    /// It has an open model of its own, for all of its accounts or for some.
    server_ai,
    telegram,
    /// It has terms of use, which whoever makes an account accepts.
    terms,
    /// It turns speech into words.
    voice,
}

/// `/api/signin/options`
pub(crate) fn routes(entry: &Arc<Entry>, joining: &Arc<Joining>, identities: &Arc<Identities>, workspaces: &Workspaces) -> Routes {
    let server = Server { entry: Arc::clone(entry), joining: Arc::clone(joining), identities: Arc::clone(identities), mode: workspaces.making().mode };
    Routes::new().at("/api/signin/options", Who::ANYBODY, get(show).with_state(Arc::new(server)))
}

async fn show(State(this): State<Arc<Server>>) -> Answer<Json<Options>> {
    let Entry { kit, post, texts, .. } = &*this.entry;
    let joining = Arc::clone(&this.joining);
    let (addresses, accounts_left) = kit.look_at_all(move |everyone| Ok((ways_in::any_address(everyone)?, joining.left(everyone)?))).await?;
    let set = &kit.settings;
    let offered = kit.offered();
    let offers = |what| offered.contains(what);
    let has = Has {
        apps: offers("apps"),
        devices: offers("devices"),
        events: kit.events().is_some(),
        gallery_proposals: offers("galleryProposals"),
        mailboxes: set.mailboxes,
        other_servers: set.other_servers,
        pages: set.pages,
        passkeys: offers("passkeys"),
        server_ai: offers("serverAi"),
        telegram: offers("telegram"),
        terms: texts.terms.is_some(),
        voice: offers("voice"),
    };
    Ok(Json(Options {
        addresses,
        codes: post.is_set_up(),
        privacy: texts.privacy,
        imprint: texts.imprint,
        app_name: set.name.clone(),
        registration: this.joining.registration,
        workspace_mode: this.mode,
        accounts_left,
        has,
        providers: this.identities.offered(),
    }))
}
