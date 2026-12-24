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
mod instead;
mod mirror;
mod sites;

use std::sync::Arc;

use axum::Router;
use tilee_boards::Boards;
use tilee_kit::{Kit, Routes};
use tilee_scripts::Scripts;

use background::Background;
use frames::Frames;
use sites::Sites;

pub use sites::commands;

pub struct Tiles {
    kit: Arc<Kit>,
    scripts: Scripts,
    frames: Arc<Frames>,
    background: Background,
    /// A hub without accounts has none, as no workspace sends it anything.
    sites: Option<Arc<Sites>>,
}

impl Tiles {
    #[must_use]
    pub fn new(kit: &Arc<Kit>, boards: &Boards, scripts: &Scripts) -> Self {
        let background = Background::new(kit);
        let sites = (!kit.settings.is_local()).then(|| Sites::new(kit, boards));
        Self { kit: Arc::clone(kit), scripts: scripts.clone(), frames: Frames::new(kit, boards, scripts, &background), background, sites }
    }

    /// What a person and their workspace ask for at the page's address.
    pub fn routes(&self) -> Routes {
        let routes = self.background.routes();
        if let Some(sites) = &self.sites { routes.and(sites.routes()) } else { routes }
    }

    /// All that is at the tiles' address. `others` are the routes that other areas have there: for [`tilee_kit::Who::SERVICE`],
    /// as nobody is signed in. An answer without a `Content-Security-Policy` gets all the headers of a tile's document.
    pub fn serve(&self, others: Routes) -> Router {
        let routes = self.frames.routes().and(self.background.picture()).and(mirror::routes(&self.kit, &self.scripts)).and(others);
        let around = |routes| door::around(routes, &self.kit, self.frames.headers().clone());
        if let Some(sites) = &self.sites { sites.at_their_hosts(around(routes.and(sites.served()))) } else { around(routes) }
    }

    /// Whether a site has this host of its own, which is in lower case and has its port if it has one. The tiles' port
    /// answers under those too.
    pub fn is_host_of_a_site(&self) -> impl Fn(&str) -> bool + Send + Sync + 'static {
        let sites = self.sites.clone();
        move |host| sites.as_ref().is_some_and(|sites| sites.hosts().given(host).is_some())
    }

    /// The same for the name of a host, whatever its port is. What is there is by people of this server, and nothing that
    /// comes from there is to be taken for somebody else's.
    pub fn is_name_of_a_site(&self) -> impl Fn(&str) -> bool + Send + Sync + 'static {
        let sites = self.sites.clone();
        move |name| sites.as_ref().is_some_and(|sites| sites.hosts().has_name(name))
    }
}
