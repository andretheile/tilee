//! The AI apps that a person lets use their board, such as Claude and ChatGPT: how one is let in, and what it can have done
//! there. There are none unless the operator says so (`MCP=on`), and none on a hub without accounts.
//!
//! An app says who it is ([`app`]), by a document at an address of its own ([`documents`]) or by registering. The person who
//! uses it is brought here, sees what it asks for, and lets it in with their password ([`authorization`]). The app gets a
//! code for that and exchanges it for tokens ([`server`]). It is OAuth 2.1, with this server as the one that lets in and as
//! the one that is let into, and all of it that is kept is in [`store`].

mod app;
mod authorization;
mod documents;
mod server;
mod settings;
mod store;

use std::sync::Arc;
use std::time::Duration;

use tilee_kit::clients::Client;
use tilee_kit::limits::Rate;
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Kit, Routes};
use tilee_net::Net;

use app::ReturnAddress;
use documents::Documents;
use settings::Settings;
use store::Store;

const MINUTE: Duration = Duration::from_secs(60);
const HOUR: Duration = Duration::from_secs(60 * 60);

struct Apps {
    kit: Arc<Kit>,
    settings: Settings,
    documents: Documents,
    /// Whether this is the name of a site that somebody publishes here.
    is_site: Box<dyn Fn(&str) -> bool + Send + Sync>,
    requests: Rate<Client>,
    registrations: Rate<Client>,
    looks: Rate<Arc<str>>,
}

/// The routes of the apps, if there may be any. `is_site` says whether a host name is the one of a site that somebody
/// publishes on this server: no app is taken for one that is there.
pub fn routes(kit: &Arc<Kit>, env: &Env, net: &Net, is_site: impl Fn(&str) -> bool + Send + Sync + 'static) -> Result<Routes, Wrong> {
    let Some(settings) = Settings::read(env, &kit.settings)? else { return Ok(Routes::new()) };
    let apps = Arc::new(Apps {
        kit: Arc::clone(kit),
        settings,
        documents: Documents::new(net),
        is_site: Box::new(is_site),
        requests: Rate::new(600, MINUTE).forgetting(),
        registrations: Rate::new(30, HOUR).forgetting(),
        looks: Rate::new(20, MINUTE).forgetting(),
    });
    let forgets = Arc::clone(kit);
    kit.work.every("oauth", HOUR, move || forgets.change_all(|everyone| Store::of(everyone).forget_what_ran_out()));
    Ok(authorization::routes(&apps).and(server::routes(&apps)))
}

impl Apps {
    /// Whether the operator has people sent back there. The log has where not, so that they learn what to add.
    fn may_return_to(&self, address: &ReturnAddress) -> Result<(), String> {
        let (returns, host) = (&self.settings.returns, address.host());
        if returns.allows(address) {
            return Ok(());
        }
        let path = returns.goes_by_path(address.url().host_str().unwrap_or_default()).then(|| address.url().path().chars().take(200).collect::<String>());
        match &path {
            Some(path) => self.kit.log.warn("oauth.redirect-host-refused", &[("host", &host), ("path", path)]),
            None => self.kit.log.warn("oauth.redirect-host-refused", &[("host", &host)]),
        }
        Err(format!("this server does not send people back to {host}"))
    }
}
