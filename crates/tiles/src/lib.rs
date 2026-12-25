//! All that is served at the tiles' own address, and what belongs to it.
//!
//! That address is another site than the page's, so that a tile, which may be made by anybody, is never a part of the
//! page for a browser. What is asked for there comes from frames and from strangers, and nobody is signed in: an address
//! says itself what it leads to and for whom it was made. That it was made here is no right yet. Whether they may
//! still see it is asked every time, so a share that ended shows nothing any more, however new the address is.
//!
//! What is there is shown in the frames of the page and is no page of its own: a browser that wants to open it as one is
//! refused, and every document stays in its sandbox however it is loaded.

mod background;
mod door;
mod frames;
mod given;
mod instead;
mod led;
mod mirror;
mod others;
mod sight;
mod sites;

use std::sync::Arc;

use axum::Router;
use tilee_boards::Boards;
use tilee_channels::Channels;
use tilee_chat::Chat;
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Answer, Kit, Refusal, Routes};
use tilee_scripts::Scripts;

use background::Background;
use frames::Frames;
use given::Given;
use sight::Sight;
use sites::Sites;

pub use given::archive;
pub use others::{Backdrop, ShownAnew, ToOthers};
pub use sites::commands;

pub struct Tiles {
    kit: Arc<Kit>,
    chat: Chat,
    scripts: Scripts,
    frames: Arc<Frames>,
    background: Background,
    /// What workspaces send besides their boards. A hub without accounts has none that does.
    sent: Option<Sent>,
}

struct Sent {
    sites: Arc<Sites>,
    given: Arc<Given>,
}

impl Tiles {
    pub fn new(kit: &Arc<Kit>, env: &Env, channels: &Channels, boards: &Boards, chat: &Chat, scripts: &Scripts) -> Result<Self, Wrong> {
        let background = Background::new(kit);
        let sight = Sight::new(kit, boards, &background);
        let sent = if kit.settings.is_local() { None } else { Some(Sent { sites: Sites::new(kit, boards), given: Given::new(kit, env, channels, boards, chat, &sight)? }) };
        let frames = Frames::new(kit, boards, scripts, &sight, sent.as_ref().map(|sent| &sent.given));
        Ok(Self { kit: Arc::clone(kit), chat: chat.clone(), scripts: scripts.clone(), frames, background, sent })
    }

    /// What a person and their workspace ask for at the page's address.
    pub fn routes(&self) -> Routes {
        let routes = self.background.routes();
        if let Some(Sent { sites, given }) = &self.sent { routes.and(sites.routes()).and(given.routes()) } else { routes }
    }

    /// All that is at the tiles' address. `others` are the routes that other areas have there: for [`tilee_kit::Who::SERVICE`],
    /// as nobody is signed in. An answer without a `Content-Security-Policy` gets all the headers of a tile's document.
    pub fn serve(&self, others: Routes) -> Router {
        let routes = self.frames.routes().and(self.background.picture()).and(mirror::routes(&self.kit, &self.scripts)).and(led::routes(&self.kit, &self.chat)).and(others);
        let around = |routes| door::around(routes, &self.kit, self.frames.headers().clone());
        if let Some(Sent { sites, given }) = &self.sent { sites.at_their_hosts(around(routes.and(sites.served()).and(given.served()))) } else { around(routes) }
    }

    /// Whether a site has this host of its own, which is in lower case and has its port if it has one. The tiles' port
    /// answers under those too.
    pub fn is_host_of_a_site(&self) -> impl Fn(&str) -> bool + Send + Sync + 'static {
        let sites = self.sent.as_ref().map(|sent| Arc::clone(&sent.sites));
        move |host| sites.as_ref().is_some_and(|sites| sites.hosts().given(host).is_some())
    }

    /// The same for the name of a host, whatever its port is. What is there is by people of this server, and nothing that
    /// comes from there is to be taken for somebody else's.
    pub fn is_name_of_a_site(&self) -> impl Fn(&str) -> bool + Send + Sync + 'static {
        let sites = self.sent.as_ref().map(|sent| Arc::clone(&sent.sites));
        move |name| sites.as_ref().is_some_and(|sites| sites.hosts().has_name(name))
    }
}

/// Does what takes long beside the threads that answer.
pub(crate) async fn aside<T: Send + 'static>(work: impl FnOnce() -> Answer<T> + Send + 'static) -> Answer<T> {
    tokio::task::spawn_blocking(work).await.unwrap_or_else(|error| Err(Refusal::broken(error)))
}
