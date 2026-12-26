//! Search by meaning: which of a person's tiles, and what of the library, answers what somebody asks for in their own
//! words.
//!
//! A service beside the hub turns a text into a vector (`crates/embed`, at `EMBED_URL`), and two texts mean the closer the same
//! the closer their vectors are (`crates/search`). The hub keeps one of each tile that is published and of each thing that
//! the library shows, and compares them with that of a request.
//!
//! [`Meaning`] brings them up to date by itself, one after the other, behind all else that goes on. Nobody waits for it:
//! while it cannot say for certain what answers a request, [`Meaning::near`] says that, and whoever asked goes by the words.
//!
//! An account's tiles are compared for that account alone. No request and no text of a tile goes into the log.

mod index;
mod kept;
mod model;
mod service;
mod waiting;

use std::sync::Arc;

use futures_util::future::BoxFuture;
use tilee_boards::{Boards, View};
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Answer, Kit, aside};
use tilee_net::Net;
use tilee_rules::Language;
use tilee_rules::names::TileName;
use tilee_search::{Found, Vectors};

use index::{Index, Ready};
use kept::Kept;
use service::Service;

/// Copies are the same one.
#[derive(Clone)]
pub struct Meaning(Arc<Index>);

/// What it is built on.
pub struct On<'a> {
    pub kit: &'a Arc<Kit>,
    pub net: &'a Net,
    pub boards: &'a Boards,
}

/// What the library shows to everybody on this server.
pub trait Library: Send + Sync + 'static {
    /// All of it as it is now. It is asked after each [`Meaning::library_changed`], and now and then besides.
    fn all(&self) -> BoxFuture<'_, Answer<Vec<Thing>>>;

    /// The text of one of these, unless it is gone by now. It is asked only for what is new, or has another mark.
    fn read<'a>(&'a self, thing: &'a Thing) -> BoxFuture<'a, Answer<Option<Text>>>;
}

/// Something in the library, in one of the languages in which it is there.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Thing {
    pub id: String,
    /// `None` when its text is the same for everybody.
    pub language: Option<Language>,
    /// Another one whenever its text is.
    pub mark: String,
}

pub struct Text {
    pub title: String,
    pub description: String,
    /// Its `index.html`.
    pub page: Option<String>,
}

/// What answers a request, each with how well, the best first. All of it does: there is nothing in it that only comes
/// closer than the rest.
#[derive(Debug, Default, PartialEq)]
pub struct Near {
    pub own: Vec<(TileName, f64)>,
    pub library: Vec<(String, f64)>,
}

impl Meaning {
    /// `None` when the server has no such service, or no library since it has no accounts.
    pub fn new(env: &Env, on: On<'_>, library: impl Library) -> Result<Option<Self>, Wrong> {
        let Some(service) = Service::read(env, on.net)? else { return Ok(None) };
        if on.kit.settings.is_local() {
            return Ok(None);
        }
        Ok(Some(Self(Index::begin(on.kit, on.boards, service, Box::new(library)))))
    }

    /// Something that the library shows came, went or has another text. Until that is taken in, requests go by the words,
    /// so that nobody is shown what is gone and nothing new is missed.
    pub fn library_changed(&self) {
        self.0.library_changed();
    }

    /// What of the library answers a request, and of the published tiles of `own_of`. `None` when that cannot be said for
    /// certain now: the service is away or takes too long, or something that might answer has no vector yet.
    pub async fn near(&self, request: &str, own_of: Option<&Arc<str>>) -> Answer<Option<Near>> {
        let Some(Ready { model, library }) = self.0.ready() else { return Ok(None) };
        let Some(asked) = self.0.request(&model, request).await else { return Ok(None) };
        let (mut own, mut tiles) = (Vectors::default(), Vec::new());
        if let Some(account) = own_of {
            tiles.extend(self.0.boards.board(account, View::Published).await?.tiles.keys().cloned());
            let (of, name) = (Arc::clone(account), model.kept_as.clone());
            let kept = self.0.kit.look_at_all(move |all| Ok(Kept::of(all).own(&of, &name)?)).await?;
            let has_none = |tile: &TileName| !kept.contains_key(&**tile);
            if tiles.iter().any(|tile| has_none(tile) && model.refused(account, tile).is_none()) {
                return Ok(None);
            }
            kept.iter().for_each(|(tile, vector)| _ = own.add(tile, vector));
        }
        let compared = aside(move || {
            let rest = model.reference.middle(&asked);
            Ok([own.answers(&asked, model.rule, rest), library.answers(&asked, model.rule, rest)].map(best_first))
        });
        let [own, library] = compared.await?;
        // One that is not on the board any more is left out.
        let own = own.into_iter().filter_map(|(name, score)| Some((tiles.iter().find(|tile| ***tile == *name)?.clone(), score)));
        Ok(Some(Near { own: own.collect(), library }))
    }
}

/// Those that answer equally well are in the order of their names.
fn best_first(mut found: Vec<Found>) -> Vec<(String, f64)> {
    found.sort_by(|a, b| b.score.total_cmp(&a.score).then_with(|| a.name.cmp(&b.name)));
    found.into_iter().map(|Found { name, score }| (name, score)).collect()
}
