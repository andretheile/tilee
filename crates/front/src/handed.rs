//! A file the hub hands to a caller. The hub decides who gets it and says where it lies; the front reads it
//! from the disk and sends it piece by piece, as fast as the caller takes it.
//!
//! What anybody may load, the libraries of the tiles, has bounds here as well: each send holds one of a few
//! [`Places`], and a caller that takes it too slowly is cut.

use std::collections::{HashMap, VecDeque};
use std::io;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::Duration;

use futures_util::TryStreamExt;
use http_body_util::{BodyExt, StreamBody};
use hyper::body::Frame;
use hyper::header::HeaderValue;
use percent_encoding::percent_decode;
use tokio::fs::OpenOptions;
use tokio::io::AsyncReadExt;
use tokio::sync::Notify;
use tokio::time::{Instant, sleep};
use tokio_util::io::ReaderStream;

use crate::pass::AnswerBody;

/// What one caller has in memory of its file.
const PIECE: usize = 64 * 1024;

/// Sends under way that hold a place: of all callers, and of one.
const PLACES: usize = 128;
const PLACES_OF_ONE: usize = 8;

/// A caller takes at least this many bytes a second, over each `STRETCH`. Not on average since the start: a
/// connection's buffers take several MB at once, and a caller that then stops would hold its place for long.
const LEAST_RATE: u64 = 16 * 1024;
const STRETCH: Duration = Duration::from_secs(30);
const LOOK_EVERY: Duration = Duration::from_secs(5);

/// The length and the content of the file at `place`, a path the hub wrote with `encodeURI`.
pub async fn body(place: &HeaderValue, held: Option<Place>) -> io::Result<(u64, AnswerBody)> {
    let place = percent_decode(place.as_bytes()).decode_utf8().map_err(io::Error::other)?;
    let file = OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW).open(&*place).await?;
    let about = file.metadata().await?;
    if !about.is_file() {
        return Err(io::Error::other("not a file"));
    }
    // Never more than the length that is said, should the file grow meanwhile.
    let pieces = ReaderStream::with_capacity(file.take(about.len()), PIECE).inspect_ok(move |piece| {
        if let Some(held) = &held {
            held.taken.fetch_add(piece.len() as u64, Ordering::Relaxed);
        }
    });
    Ok((about.len(), StreamBody::new(pieces.map_ok(Frame::data).map_err(Into::into)).boxed()))
}

/// Who is being sent such a file, by the name the hub gives the caller.
#[derive(Clone, Default)]
pub struct Places(Arc<Mutex<HashMap<HeaderValue, usize>>>);

/// One send; its place is free again when it is dropped.
pub struct Place {
    places: Places,
    caller: HeaderValue,
    taken: Arc<AtomicU64>,
}

impl Places {
    /// None when all are taken. `cut` ends the caller's connection, once it is too slow.
    pub fn take(&self, caller: HeaderValue, cut: Arc<Notify>) -> Option<Place> {
        let mut held = self.lock();
        let of_one = held.get(&caller).copied().unwrap_or(0);
        if of_one >= PLACES_OF_ONE || held.values().sum::<usize>() >= PLACES {
            return None;
        }
        held.insert(caller.clone(), of_one + 1);
        let taken = Arc::default();
        tokio::spawn(cut_when_slow(Arc::downgrade(&taken), cut));
        Some(Place { places: self.clone(), caller, taken })
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<HeaderValue, usize>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        let mut held = self.places.lock();
        match held.get_mut(&self.caller) {
            Some(more) if *more > 1 => *more -= 1,
            _ => drop(held.remove(&self.caller)),
        }
    }
}

async fn cut_when_slow(taken: Weak<AtomicU64>, cut: Arc<Notify>) {
    // What was taken at each look over the last stretch.
    let mut looks = VecDeque::from([(Instant::now(), 0)]);
    loop {
        sleep(LOOK_EVERY).await;
        let Some(taken) = taken.upgrade().map(|taken| taken.load(Ordering::Relaxed)) else { return };
        let now = Instant::now();
        while looks.get(1).is_some_and(|(at, _)| now - *at >= STRETCH) {
            looks.pop_front();
        }
        let (since, before) = looks[0];
        if now - since >= STRETCH && taken - before < LEAST_RATE * (now - since).as_secs() {
            cut.notify_one();
            return;
        }
        looks.push_back((now, taken));
    }
}

#[cfg(test)]
mod tests {
    use tokio::time::timeout;

    use super::*;

    fn name(name: &'static str) -> HeaderValue {
        HeaderValue::from_static(name)
    }

    #[tokio::test]
    async fn one_caller_has_a_few_places_and_all_have_a_bound() {
        let places = Places::default();
        let take = |caller| places.take(caller, Arc::default());
        let mut held: Vec<Place> = (0..PLACES_OF_ONE).map(|_| take(name("a")).unwrap()).collect();
        assert!(take(name("a")).is_none());
        held.pop();
        held.push(take(name("a")).unwrap());

        for other in PLACES_OF_ONE..PLACES {
            held.push(take(HeaderValue::from(other)).unwrap());
        }
        assert!(take(name("b")).is_none());
        held.clear();
        assert!(places.lock().is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn who_takes_too_little_over_a_stretch_is_cut() {
        let cut = Arc::new(Notify::new());
        let place = Places::default().take(name("a"), cut.clone()).unwrap();
        // At first much, as a connection's buffers do, then just enough for two minutes, then nothing.
        place.taken.fetch_add(8 << 20, Ordering::Relaxed);
        for _ in 0..120 {
            assert!(timeout(Duration::from_secs(1), cut.notified()).await.is_err());
            place.taken.fetch_add(LEAST_RATE, Ordering::Relaxed);
        }
        let stopped = Instant::now();
        cut.notified().await;
        assert!(stopped.elapsed() <= STRETCH + LOOK_EVERY, "{:?}", stopped.elapsed());
    }

    #[tokio::test(start_paused = true)]
    async fn a_send_that_is_over_cuts_nothing() {
        let cut = Arc::new(Notify::new());
        drop(Places::default().take(name("a"), cut.clone()).unwrap());
        assert!(timeout(STRETCH * 3, cut.notified()).await.is_err());
    }
}
