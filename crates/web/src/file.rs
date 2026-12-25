//! A file from the disk, piece by piece, as fast as the one who asked takes it. Whoever holds something already does not
//! get it again.

use std::collections::{HashMap, VecDeque};
use std::io;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::Duration;

use axum::body::Body;
use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse as _, Response};
use futures_util::TryStreamExt as _;
use rustix::fs::OFlags;
use rustix::io::Errno;
use tilee_kit::clients::Client;
use tilee_kit::limits::Wait;
use tilee_kit::{Answer, Refusal};
use tokio::fs::OpenOptions;
use tokio::io::AsyncReadExt as _;
use tokio::time::{Instant, sleep};
use tokio_util::io::ReaderStream;

use crate::connection::Cut;
use crate::negotiate::{self, text};

/// What is in memory of a file for each one who loads it.
const PIECE: usize = 64 * 1024;

/// How many files go out at a time to those who need no right: to all, and to one.
const PLACES: usize = 128;
const PLACES_OF_ONE: usize = 8;

/// Such a one takes at least this many bytes a second, over each `STRETCH`. Not on average since the start: a connection's
/// buffers take several MB at once, and whoever then stops would hold a place for long.
const LEAST_RATE: u64 = 16 * 1024;
const STRETCH: Duration = Duration::from_secs(30);
const LOOK_EVERY: Duration = Duration::from_secs(5);

/// Sends the file at `path` to somebody who may have it and `asked` for it with these headers, with `headers` on the
/// answer. Whoever holds it already by the `ETag` among them is told so. 404 `file_gone` when it is not there; a link
/// counts as no file.
pub async fn send(asked: &HeaderMap, path: &Path, headers: HeaderMap) -> Answer<Response> {
    match held(&text(asked, &header::IF_NONE_MATCH), headers) {
        Ok(held) => Ok(held),
        Err(headers) => start(path, None, headers, None).await,
    }
}

/// Answers with something that is in memory, with `headers` on it, or as [`send`] does to somebody who holds it already.
pub fn unless_held(asked: &HeaderMap, headers: HeaderMap, body: impl Into<Body>) -> Response {
    held(&text(asked, &header::IF_NONE_MATCH), headers).unwrap_or_else(|headers| (headers, body.into()).into_response())
}

/// Files that anybody may load who knows the address. Nobody can keep the hub busy with many slow loads: each has one of a
/// few places, and ends when it is too slow.
#[derive(Clone, Default)]
pub struct ForAnybody(Arc<Mutex<HashMap<Client, usize>>>);

/// Who loads such a file. A handler takes it from the request.
pub struct Loads {
    client: Client,
    /// The versions that the client has.
    holds: String,
    /// It asks what it would get, and loads nothing.
    is_head: bool,
    cut: Cut,
}

impl<S: Sync> FromRequestParts<S> for Loads {
    type Rejection = Refusal;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Answer<Self> {
        let Ok(client) = Client::from_request_parts(parts, state).await;
        Ok(Self {
            client: site_of(client),
            holds: text(&parts.headers, &header::IF_NONE_MATCH),
            is_head: parts.method == Method::HEAD,
            cut: parts.extensions.get().cloned().unwrap_or_default(),
        })
    }
}

impl ForAnybody {
    /// As [`send`], or 503 `busy` while too many load something. A file that has not this `length` any more is none: whoever
    /// got a part of it might keep that for good.
    pub async fn send(&self, to: Loads, path: &Path, length: u64, headers: HeaderMap) -> Answer<Response> {
        let headers = match held(&to.holds, headers) {
            Ok(held) => return Ok(held),
            Err(headers) => headers,
        };
        if to.is_head {
            return start(path, Some(length), headers, None).await;
        }
        let Some(place) = self.take(to) else {
            let busy = Refusal::new(StatusCode::SERVICE_UNAVAILABLE, "busy", "too many files are being sent; try again in a moment");
            return Err(instead(busy.retry_after(Wait(Duration::from_secs(5))), headers));
        };
        start(path, Some(length), headers, Some(place)).await
    }

    fn take(&self, Loads { client, cut, .. }: Loads) -> Option<Place> {
        let mut held = self.lock();
        let of_one = held.get(&client).copied().unwrap_or(0);
        if of_one >= PLACES_OF_ONE || held.values().sum::<usize>() >= PLACES {
            return None;
        }
        held.insert(client, of_one + 1);
        let taken = Arc::default();
        tokio::spawn(cut_when_slow(Arc::downgrade(&taken), cut));
        Some(Place { places: self.clone(), client, taken })
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<Client, usize>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Whom a place is counted for. Of an IPv6 address that is its /48 and not its /64, as elsewhere: anybody gets a /48 for
/// nothing, and with a few readers in each /64 of it would hold all the places.
fn site_of(client: Client) -> Client {
    match client {
        Client::V6([a, b, c, _]) => Client::V6([a, b, c, 0]),
        client => client,
    }
}

/// The answer to somebody who holds the version that `headers` name, or else the headers again.
fn held(holds: &str, headers: HeaderMap) -> Result<Response, HeaderMap> {
    let is_held = headers.get(header::ETAG).and_then(|etag| etag.to_str().ok()).is_some_and(|etag| negotiate::holds(holds, etag));
    if is_held { Ok((StatusCode::NOT_MODIFIED, headers).into_response()) } else { Err(headers) }
}

/// One load; its place is free again when this is dropped.
struct Place {
    places: ForAnybody,
    client: Client,
    taken: Arc<AtomicU64>,
}

impl Drop for Place {
    fn drop(&mut self) {
        let mut held = self.places.lock();
        match held.get_mut(&self.client) {
            Some(more) if *more > 1 => *more -= 1,
            _ => _ = held.remove(&self.client),
        }
    }
}

async fn start(path: &Path, expected: Option<u64>, headers: HeaderMap, place: Option<Place>) -> Answer<Response> {
    let gone = || Refusal::missing("file_gone", "the file is not there any more");
    let (length, body) = match read(path, place).await {
        Ok((length, _)) if expected.is_some_and(|expected| expected != length) => return Err(instead(gone(), headers)),
        Ok(read) => read,
        Err(error) if is_none(&error) => return Err(instead(gone(), headers)),
        Err(error) => return Err(instead(error.into(), headers)),
    };
    Ok((headers, [(header::CONTENT_LENGTH, length)], body).into_response())
}

/// Whether there is no file, or something else in its place.
fn is_none(error: &io::Error) -> bool {
    matches!(error.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory | io::ErrorKind::IsADirectory) || error.raw_os_error() == Some(Errno::LOOP.raw_os_error())
}

async fn read(path: &Path, place: Option<Place>) -> io::Result<(u64, Body)> {
    let file = OpenOptions::new().read(true).custom_flags(OFlags::NOFOLLOW.bits().cast_signed()).open(path).await?;
    let about = file.metadata().await?;
    if !about.is_file() {
        return Err(io::ErrorKind::IsADirectory.into());
    }
    // Never more than the length that is said, should the file grow meanwhile.
    let pieces = ReaderStream::with_capacity(file.take(about.len()), PIECE).inspect_ok(move |piece| {
        if let Some(place) = &place {
            place.taken.fetch_add(piece.len() as u64, Ordering::Relaxed);
        }
    });
    Ok((about.len(), Body::from_stream(pieces)))
}

/// `refusal` with what a page may do with the answer, as the file itself would have had it. Nobody keeps it, as the file may
/// be had a moment later.
fn instead(refusal: Refusal, headers: HeaderMap) -> Refusal {
    let of_the_file = [header::CONTENT_DISPOSITION, header::CONTENT_LENGTH, header::CONTENT_TYPE, header::ETAG, header::CACHE_CONTROL];
    let refusal = refusal.header(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.iter().filter(|(name, _)| !of_the_file.contains(name)).fold(refusal, |refusal, (name, value)| refusal.header(name.clone(), value.clone()))
}

async fn cut_when_slow(taken: Weak<AtomicU64>, cut: Cut) {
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
            cut.now();
            return;
        }
        looks.push_back((now, taken));
    }
}

#[cfg(test)]
mod tests {
    use std::net::Ipv4Addr;

    use axum::body::to_bytes;
    use tokio::time::timeout;

    use super::*;

    fn loads(client: usize) -> Loads {
        Loads { client: Ipv4Addr::from(u32::try_from(client).unwrap()).into(), holds: String::new(), is_head: false, cut: Cut::default() }
    }

    #[tokio::test]
    async fn sends_a_file_and_says_what_a_page_may_do_with_it_also_when_it_is_gone() {
        let folder = tempfile::tempdir().unwrap();
        let (file, link) = (folder.path().join("a.png"), folder.path().join("b.png"));
        std::fs::write(&file, vec![7; 200_000]).unwrap();
        std::os::unix::fs::symlink(&file, &link).unwrap();
        let headers = HeaderMap::from_iter([
            (header::CONTENT_TYPE, HeaderValue::from_static("image/png")),
            (header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff")),
            (header::ETAG, HeaderValue::from_static("\"a\"")),
        ]);
        let answer = send(&HeaderMap::new(), &file, headers.clone()).await.unwrap();
        assert_eq!((&answer.headers()[header::CONTENT_LENGTH], &answer.headers()[header::CONTENT_TYPE]), (&HeaderValue::from(200_000), &HeaderValue::from_static("image/png")));
        assert_eq!(to_bytes(answer.into_body(), 1 << 20).await.unwrap(), vec![7; 200_000]);

        for path in [&link, &folder.path().join("c.png"), &file.join("d.png"), &folder.path().to_owned()] {
            let refusal = send(&HeaderMap::new(), path, headers.clone()).await.unwrap_err();
            assert_eq!(refusal.code(), "file_gone", "{path:?}");
            let answer = refusal.into_response();
            assert_eq!((&answer.headers()[header::X_CONTENT_TYPE_OPTIONS], &answer.headers()[header::CACHE_CONTROL]), (&"nosniff".parse().unwrap(), &"no-store".parse().unwrap()));
            assert!(!answer.headers().contains_key(header::ETAG) && answer.headers()[header::CONTENT_TYPE] == "application/json");
        }
        let places = ForAnybody::default();
        assert_eq!(places.send(loads(0), &file, 200_001, headers.clone()).await.unwrap_err().code(), "file_gone", "cut short");
        assert_eq!(places.send(loads(0), &file, 200_000, headers).await.unwrap().status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn whoever_has_the_version_is_told_so_without_the_file() {
        let headers = HeaderMap::from_iter([(header::ETAG, HeaderValue::from_static("\"a\""))]);
        let places = ForAnybody::default();
        for holds in ["\"a\"", "W/\"a\"", "\"b\", \"a\"", "*"] {
            let asked = HeaderMap::from_iter([(header::IF_NONE_MATCH, HeaderValue::from_static(holds))]);
            let to = Loads { holds: holds.to_owned(), ..loads(0) };
            let in_memory = unless_held(&asked, headers.clone(), "what is held");
            for answer in [send(&asked, Path::new("/none"), headers.clone()).await, places.send(to, Path::new("/none"), 1, headers.clone()).await, Ok(in_memory)] {
                let answer = answer.unwrap();
                assert_eq!((answer.status(), &answer.headers()[header::ETAG]), (StatusCode::NOT_MODIFIED, &headers[header::ETAG]), "{holds}");
            }
        }
        let asked = HeaderMap::from_iter([(header::IF_NONE_MATCH, HeaderValue::from_static("\"b\""))]);
        assert_eq!(send(&asked, Path::new("/none"), headers.clone()).await.unwrap_err().code(), "file_gone");
        let answer = unless_held(&asked, headers.clone(), "what is new");
        assert_eq!((answer.status(), &answer.headers()[header::ETAG]), (StatusCode::OK, &headers[header::ETAG]));
        assert_eq!(to_bytes(answer.into_body(), 64).await.unwrap(), "what is new");
    }

    #[test]
    fn who_has_many_addresses_is_one() {
        let of = |address: &str| site_of(address.parse::<std::net::IpAddr>().unwrap().into());
        assert_eq!(of("2001:db8:1:2::1"), of("2001:db8:1:ffff::1"));
        assert_ne!(of("2001:db8:1::1"), of("2001:db8:2::1"));
        assert_ne!(of("192.0.2.1"), of("192.0.2.2"));
    }

    #[tokio::test]
    async fn one_has_a_few_places_and_all_have_a_bound() {
        let places = ForAnybody::default();
        let mut held: Vec<Place> = (0..PLACES_OF_ONE).map(|_| places.take(loads(0)).unwrap()).collect();
        assert!(places.take(loads(0)).is_none());
        held.pop();
        held.push(places.take(loads(0)).unwrap());

        held.extend((PLACES_OF_ONE..PLACES).map(|other| places.take(loads(other)).unwrap()));
        assert!(places.take(loads(PLACES)).is_none());
        let refusal = places.send(loads(PLACES), Path::new("/"), 1, HeaderMap::new()).await.unwrap_err();
        assert_eq!(refusal.code(), "busy");
        assert_eq!(refusal.into_response().headers()[header::RETRY_AFTER], "5");
        let asks = Loads { is_head: true, ..loads(PLACES) };
        assert_eq!(places.send(asks, Path::new("/"), 1, HeaderMap::new()).await.unwrap_err().code(), "file_gone", "is answered, as it takes no place");
        held.clear();
        assert!(places.lock().is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn who_takes_too_little_over_a_stretch_is_cut() {
        let cut = Cut::default();
        let place = ForAnybody::default().take(Loads { cut: cut.clone(), ..loads(0) }).unwrap();
        // At first much, as a connection's buffers do, then just enough for two minutes, then nothing.
        place.taken.fetch_add(8 << 20, Ordering::Relaxed);
        for _ in 0..120 {
            assert!(timeout(Duration::from_secs(1), cut.cut()).await.is_err());
            place.taken.fetch_add(LEAST_RATE, Ordering::Relaxed);
        }
        let stopped = Instant::now();
        cut.cut().await;
        assert!(stopped.elapsed() <= STRETCH + LOOK_EVERY, "{:?}", stopped.elapsed());
    }

    #[tokio::test(start_paused = true)]
    async fn a_load_that_is_over_cuts_nothing() {
        let cut = Cut::default();
        drop(ForAnybody::default().take(Loads { cut: cut.clone(), ..loads(0) }).unwrap());
        assert!(timeout(STRETCH * 3, cut.cut()).await.is_err());
    }
}
