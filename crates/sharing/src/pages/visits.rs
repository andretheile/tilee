//! The pages and links that strangers have open: how many that may be, and what they hear.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use axum::http::StatusCode;
use tilee_boards::TileId;
use tilee_kit::clients::Client;
use tilee_kit::live::{Event, Line, Live, Stream, Topic};
use tilee_kit::{Answer, Everyone, Refusal, limits};
use tilee_storage::{Admission, Visitor};

use crate::Sharing;

/// How many may have one page or link open at once and hear at once what changes there. It is for one that is told of in a
/// post, too. Whoever comes beyond them asks for it again now and then.
const OPEN: usize = 200;
/// How many of these one client may have, so that no one has all of them. Those of a whole office may be one client.
const OF_CLIENT: usize = 10;

type OfPages = Arc<Mutex<HashMap<Arc<str>, Vec<Arc<Visit>>>>>;

#[derive(Default)]
pub(crate) struct Visits {
    places: limits::Opened<(Topic, Option<Client>)>,
    /// By the owner of the page.
    pages: OfPages,
}

/// Somebody who has an account's page open.
pub(crate) struct Visit {
    pub owner: Arc<str>,
    pub visitor: Visitor,
    pub line: Line,
    /// What they saw last, as [`super::Sight::mark`] has it.
    pub saw: tokio::sync::Mutex<String>,
    /// Somebody is about to look whether they see something else.
    looks: AtomicBool,
}

/// It is among the open ones until this is dropped.
struct Entered {
    pages: OfPages,
    visit: Arc<Visit>,
}

impl Visits {
    /// A live connection for a stranger; `what` is what they have open, as the refusal says it when too many do.
    pub fn open(&self, live: &Live, topic: &Topic, client: Client, what: &str) -> Answer<Stream> {
        let place = |of, most| self.places.open((topic.clone(), of), most);
        // The place of the client is given back when there is none of the other kind.
        let places = place(Some(client), OF_CLIENT).and_then(|one| Some((one, place(None, OPEN)?)));
        let too_many = || Refusal::new(StatusCode::TOO_MANY_REQUESTS, "too_many_streams", format!("too many open {what}; try again later"));
        Ok(live.open().keeping(places.ok_or_else(too_many)?))
    }

    /// Those who have this account's page open.
    pub fn of(&self, owner: &str) -> Vec<Arc<Visit>> {
        self.pages.lock().unwrap_or_else(PoisonError::into_inner).get(owner).cloned().unwrap_or_default()
    }

    /// Those of them who see this tile of the owner's there, each with how.
    pub(crate) fn seeing(&self, everyone: &Everyone<'_>, tile: &TileId) -> Answer<Vec<(Arc<Visit>, Admission)>> {
        let visits = self.of(&tile.owner);
        if visits.is_empty() || !everyone.page_is_shown(&tile.owner)? {
            return Ok(Vec::new());
        }
        let mut seeing = Vec::new();
        for visit in visits {
            if let Some(admission) = everyone.admission(&visit.visitor, &tile.owner, &tile.name)? {
                seeing.push((visit, admission));
            }
        }
        Ok(seeing)
    }

    /// Somebody has the page of `owner` open for as long as the stream is. Whenever something is told of the page, they are
    /// told only when they see something else than before.
    pub fn enter(&self, sharing: &Arc<Sharing>, owner: &Arc<str>, visitor: &Visitor, stream: Stream) -> (Arc<Visit>, Stream) {
        let visit = Arc::new(Visit { owner: Arc::clone(owner), visitor: visitor.clone(), line: stream.line(), saw: tokio::sync::Mutex::default(), looks: AtomicBool::new(false) });
        self.pages.lock().unwrap_or_else(PoisonError::into_inner).entry(Arc::clone(owner)).or_default().push(Arc::clone(&visit));
        let (sharing, whose) = (Arc::downgrade(sharing), Arc::downgrade(&visit));
        let stream = stream.keeping(Entered { pages: Arc::clone(&self.pages), visit: Arc::clone(&visit) }).hearing_as(Topic::Page(Arc::clone(owner)), move |_| {
            if let (Some(sharing), Some(visit)) = (sharing.upgrade(), whose.upgrade()) {
                sharing.looks_again(visit);
            }
            None
        });
        (visit, stream)
    }
}

impl Drop for Entered {
    fn drop(&mut self) {
        let mut pages = self.pages.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(visits) = pages.get_mut(&self.visit.owner) {
            visits.retain(|visit| !Arc::ptr_eq(visit, &self.visit));
            if visits.is_empty() {
                pages.remove(&self.visit.owner);
            }
        }
    }
}

impl Sharing {
    fn looks_again(self: Arc<Self>, visit: Arc<Visit>) {
        // One look is enough for all that happens before it.
        if visit.looks.swap(true, Ordering::AcqRel) {
            return;
        }
        let this = Arc::clone(&self);
        self.aside("page.not-told", async move {
            let mut saw = visit.saw.lock().await;
            visit.looks.store(false, Ordering::Release);
            let Some(sight) = this.sight(&visit.owner, &visit.visitor).await? else {
                visit.line.end();
                return Ok(());
            };
            let sees = sight.mark()?;
            if *saw != sees {
                *saw = sees;
                visit.line.tell(&Event::changed("page"));
            }
            Ok(())
        });
    }
}
