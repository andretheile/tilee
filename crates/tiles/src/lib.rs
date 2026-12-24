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

use std::sync::Arc;

use axum::Router;
use tilee_boards::Boards;
use tilee_kit::{Kit, Routes};
use tilee_scripts::Scripts;

use background::Background;
use frames::Frames;

pub struct Tiles {
    kit: Arc<Kit>,
    scripts: Scripts,
    frames: Arc<Frames>,
    background: Background,
}

impl Tiles {
    #[must_use]
    pub fn new(kit: &Arc<Kit>, boards: &Boards, scripts: &Scripts) -> Self {
        let background = Background::new(kit);
        Self { kit: Arc::clone(kit), scripts: scripts.clone(), frames: Frames::new(kit, boards, scripts, &background), background }
    }

    /// What a person asks for at the page's address.
    pub fn routes(&self) -> Routes {
        self.background.routes()
    }

    /// All that is at the tiles' address. `others` are the routes that other areas have there: for [`tilee_kit::Who::SERVICE`],
    /// as nobody is signed in. An answer without a `Content-Security-Policy` gets all the headers of a tile's document.
    pub fn serve(&self, others: Routes) -> Router {
        let routes = self.frames.routes().and(self.background.picture()).and(mirror::routes(&self.kit, &self.scripts)).and(others);
        door::around(routes, &self.kit, self.frames.headers().clone())
    }
}
