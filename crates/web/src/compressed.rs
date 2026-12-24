//! The documents of the tiles on their way to browsers.
//!
//! Whoever makes a document knows its version, which names what is in it. Each version is compressed once in each
//! encoding, however many ask for it at the same moment. What is kept has a bound, in all and for one account, and goes
//! when nobody asked for it for an hour or its account is deleted.

use std::collections::HashMap;
use std::io::{self, Write as _};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use axum::body::Bytes;
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse as _, Response};
use tokio::sync::OnceCell;
use tokio::time::Instant;

use crate::negotiate::{etag, text, versions, wanted_encodings};

/// Below this a document goes as it is: the frame around it would eat what compressing saves.
const SMALLEST: usize = 512;
/// Compressing a larger one takes more than a moment, so one account has at most `LARGE_AT_ONCE` of them under way. Its
/// next one goes as it is, and leaves the processor to the others.
const LARGE: usize = 64 * 1024;
const LARGE_AT_ONCE: usize = 2;

const MOST_BYTES: usize = 32 * 1024 * 1024;
/// What one account's documents may take of `MOST_BYTES`.
const MOST_OF_AN_ACCOUNT: usize = MOST_BYTES / 8;
const UNUSED: Duration = Duration::from_secs(60 * 60);

/// Sends documents, and keeps them compressed.
#[derive(Clone, Default)]
pub struct Compressed(Arc<Mutex<Kept>>);

/// A version of a document: what names it, and the document itself unless it was not needed.
pub struct Version {
    pub etag: String,
    pub document: Option<String>,
}

type Kept = HashMap<Name, Body>;

/// A version in an encoding.
type Name = (String, &'static str);

struct Body {
    account: String,
    used: Instant,
    /// Empty while it is compressed. `None` when that did not make it smaller.
    compressed: Arc<OnceCell<Option<Bytes>>>,
    large: bool,
}

impl Body {
    fn size(&self) -> usize {
        self.compressed.get().and_then(Option::as_ref).map_or(0, Bytes::len)
    }
}

/// Where a version is already.
enum Held {
    Nowhere,
    /// With the browser, under this name.
    There(String),
    Here(Bytes),
}

impl Compressed {
    /// Answers a request that came with the headers `asked`, with `headers` on the answer. `make` finds the version of the
    /// document that this one gets, and gives the document too unless the function it is given says that this version is
    /// there already. `account` is whose document it is.
    pub async fn answer(&self, asked: &HeaderMap, mut headers: HeaderMap, account: &str, make: impl FnOnce(&mut dyn FnMut(&str) -> bool) -> Version) -> Response {
        let held = text(asked, &header::IF_NONE_MATCH);
        let encoding = wanted_encodings(&text(asked, &header::ACCEPT_ENCODING)).first().copied();
        let mut found = Held::Nowhere;
        let made = make(&mut |etag| {
            found = self.find(etag.trim_matches('"'), &held, encoding);
            !matches!(found, Held::Nowhere)
        });
        let version = made.etag.trim_matches('"').to_owned();
        let tag = |encoding| HeaderValue::try_from(etag(&version, encoding)).unwrap_or_else(|_| HeaderValue::from_static(""));
        headers.insert(header::VARY, HeaderValue::from_static("Accept-Encoding"));
        headers.insert(header::ETAG, tag(None));
        let compressed = match (found, made.document) {
            (Held::There(theirs), _) => {
                if let Ok(theirs) = HeaderValue::try_from(theirs) {
                    headers.insert(header::ETAG, theirs);
                }
                return (StatusCode::NOT_MODIFIED, headers).into_response();
            }
            (Held::Here(compressed), _) => compressed,
            (Held::Nowhere, document) => {
                headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
                let document = Bytes::from(document.unwrap_or_default());
                let compressed = match encoding {
                    Some(encoding) if document.len() >= SMALLEST => self.compress(account, (version.clone(), encoding), document.clone()).await,
                    _ => None,
                };
                let Some(compressed) = compressed else { return (headers, document).into_response() };
                compressed
            }
        };
        headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
        headers.insert(header::ETAG, tag(encoding));
        if let Some(encoding) = encoding {
            headers.insert(header::CONTENT_ENCODING, HeaderValue::from_static(encoding));
        }
        (headers, compressed).into_response()
    }

    fn find(&self, version: &str, held: &str, encoding: Option<&'static str>) -> Held {
        if held.trim() == "*" {
            return Held::There(etag(version, None));
        }
        if let Some((_, theirs)) = versions(held).find(|(held, _)| *held == version) {
            return Held::There(theirs.to_owned());
        }
        let Some(encoding) = encoding else { return Held::Nowhere };
        let mut kept = self.lock();
        let Some(body) = kept.get_mut(&(version.to_owned(), encoding)) else { return Held::Nowhere };
        body.used = Instant::now();
        body.compressed.get().cloned().flatten().map_or(Held::Nowhere, Held::Here)
    }

    /// The document in the encoding, compressed now or before; `None` when it goes as it is.
    async fn compress(&self, account: &str, name: Name, document: Bytes) -> Option<Bytes> {
        let encoding = name.1;
        let body = begin(&mut self.lock(), account, name, document.len() > LARGE)?;
        let this = self.clone();
        // On a task of its own, which goes on when this caller leaves: others may wait for the same.
        let made = tokio::spawn(async move {
            let compressed = body.get_or_init(|| compress(document, encoding)).await.clone();
            shrink(&mut this.lock(), MOST_BYTES, MOST_OF_AN_ACCOUNT);
            compressed
        });
        made.await.ok().flatten()
    }

    /// Drops what an account that is deleted has here.
    pub fn forget(&self, account: &str) {
        self.lock().retain(|_, body| body.account != account);
    }

    /// Drops what nobody asked for lately. This is to be called now and then.
    pub fn drop_unused(&self) {
        self.lock().retain(|_, body| body.used.elapsed() < UNUSED);
    }

    fn lock(&self) -> MutexGuard<'_, Kept> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Where a version's body is or will be; `None` when its account has enough under way.
fn begin(kept: &mut Kept, account: &str, name: Name, large: bool) -> Option<Arc<OnceCell<Option<Bytes>>>> {
    let used = Instant::now();
    if let Some(body) = kept.get_mut(&name) {
        body.used = used;
        return Some(Arc::clone(&body.compressed));
    }
    let under_way = || kept.values().filter(|body| body.large && body.account == account && !body.compressed.initialized()).count();
    if large && under_way() >= LARGE_AT_ONCE {
        return None;
    }
    let compressed = Arc::new(OnceCell::new());
    kept.insert(name, Body { account: account.to_owned(), used, compressed: Arc::clone(&compressed), large });
    Some(compressed)
}

/// Drops the least recently used of an account that has more than its share, and then, while all together are too many,
/// of the account that has most.
fn shrink(kept: &mut Kept, most: usize, most_of_an_account: usize) {
    loop {
        let mut accounts: HashMap<&str, usize> = HashMap::new();
        for body in kept.values() {
            *accounts.entry(&body.account).or_default() += body.size();
        }
        let all: usize = accounts.values().sum();
        let Some((account, bytes)) = accounts.into_iter().max_by_key(|(_, bytes)| *bytes) else { return };
        if bytes <= most_of_an_account && all <= most {
            return;
        }
        let oldest = kept.iter().filter(|(_, body)| body.account == account && body.size() > 0).min_by_key(|(_, body)| body.used).map(|(name, _)| name.clone());
        let Some(oldest) = oldest else { return };
        kept.remove(&oldest);
    }
}

/// The document in `encoding`, on a thread for such work; `None` when it would not be smaller.
async fn compress(document: Bytes, encoding: &'static str) -> Option<Bytes> {
    let made = tokio::task::spawn_blocking(move || encode(&document, encoding).ok().filter(|made| made.len() < document.len()));
    made.await.ok().flatten().map(Bytes::from)
}

/// At the fast levels of each.
fn encode(document: &[u8], encoding: &str) -> io::Result<Vec<u8>> {
    match encoding {
        "zstd" => zstd::bulk::compress(document, 3),
        "br" => {
            let settings = brotli::enc::BrotliEncoderParams { quality: 4, size_hint: document.len(), ..Default::default() };
            let mut made = Vec::new();
            brotli::BrotliCompress(&mut &document[..], &mut made, &settings)?;
            Ok(made)
        }
        _ => {
            let mut made = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::new(6));
            made.write_all(document)?;
            made.finish()
        }
    }
}

#[cfg(test)]
mod tests {
    use axum::body::to_bytes;

    use super::*;
    use crate::negotiate::ENCODINGS;

    impl Compressed {
        fn put(&self, account: &str, version: &str, bytes: usize) {
            let body = begin(&mut self.lock(), account, (version.into(), "br"), false).unwrap();
            body.set(Some(vec![0; bytes].into())).unwrap();
        }

        fn has(&self, version: &str) -> bool {
            matches!(self.find(version, "", Some("br")), Held::Here(_))
        }

        /// The status, the ETag, the encoding and the size of the answer, and whether the document was made for it.
        async fn asks(&self, document: &str, holds: &str, accepts: &str) -> (u16, String, String, usize, bool) {
            let asked = HeaderMap::from_iter([(header::IF_NONE_MATCH, holds.parse().unwrap()), (header::ACCEPT_ENCODING, accepts.parse().unwrap())]);
            let mut made = false;
            let make = |is_there: &mut dyn FnMut(&str) -> bool| {
                made = !is_there("\"v1\"");
                Version { etag: "\"v1\"".into(), document: made.then(|| document.to_owned()) }
            };
            let answer = self.answer(&asked, HeaderMap::new(), "alice", make).await;
            let (parts, body) = answer.into_parts();
            let header = |name| parts.headers.get(name).map_or("", |value: &HeaderValue| value.to_str().unwrap()).to_owned();
            assert_eq!(header(header::VARY), "Accept-Encoding");
            (parts.status.as_u16(), header(header::ETAG), header(header::CONTENT_ENCODING), to_bytes(body, 1 << 20).await.unwrap().len(), made)
        }
    }

    #[test]
    fn every_encoding_can_be_read_again() {
        let document = "a document of a tile. ".repeat(400);
        let read = |encoding: &str| -> Vec<u8> {
            let made = encode(document.as_bytes(), encoding).unwrap();
            assert!(made.len() < document.len() / 10, "{encoding}: {}", made.len());
            let mut read = Vec::new();
            match encoding {
                "zstd" => read = zstd::decode_all(&made[..]).unwrap(),
                "br" => brotli::BrotliDecompress(&mut &made[..], &mut read).unwrap(),
                _ => drop(io::copy(&mut flate2::read::GzDecoder::new(&made[..]), &mut read).unwrap()),
            }
            read
        };
        for encoding in ENCODINGS {
            assert_eq!(read(encoding), document.as_bytes(), "{encoding}");
        }
    }

    #[tokio::test]
    async fn a_version_is_made_when_it_is_nowhere_yet() {
        let (compressed, document) = (Compressed::default(), "a document of a tile. ".repeat(400));
        let (status, etag, encoding, size, made) = compressed.asks(&document, "", "br, gzip").await;
        assert_eq!((status, etag.as_str(), encoding.as_str(), made), (200, "\"v1-br\"", "br", true));
        assert!(size < document.len() / 10);
        // It is kept in this encoding, and in no other.
        assert_eq!(compressed.asks(&document, "\"v0\"", "br").await, (200, "\"v1-br\"".into(), "br".into(), size, false));
        let (_, etag, _, _, made) = compressed.asks(&document, "", "gzip").await;
        assert_eq!((etag.as_str(), made), ("\"v1-gzip\"", true));
        assert_eq!(compressed.asks(&document, "", "").await, (200, "\"v1\"".into(), String::new(), document.len(), true));
        // Whoever holds it in one encoding holds it, and hears the name they know.
        for held in ["\"v1-br\"", "\"v1\"", "\"v0\", \"v1-zstd\""] {
            let theirs = held.rsplit(", ").next().unwrap();
            assert_eq!(compressed.asks(&document, held, "gzip").await, (304, theirs.into(), String::new(), 0, false), "{held}");
        }
        assert_eq!(compressed.asks(&document, "*", "gzip").await.0, 304);
    }

    #[tokio::test]
    async fn a_small_document_goes_as_it_is() {
        assert_eq!(Compressed::default().asks("a document of a tile", "", "br").await, (200, "\"v1\"".into(), String::new(), 20, true));
    }

    #[tokio::test(start_paused = true)]
    async fn an_account_pushes_out_only_its_own_and_the_largest_goes_first() {
        let compressed = Compressed::default();
        for (account, version, bytes) in [("bob", "b1", 30), ("mallory", "m1", 40), ("mallory", "m2", 40), ("mallory", "m3", 40)] {
            compressed.put(account, version, bytes);
            tokio::time::advance(Duration::from_secs(1)).await;
            shrink(&mut compressed.lock(), 200, 100);
        }
        assert_eq!(["b1", "m1", "m2", "m3"].map(|version| compressed.has(version)), [true, false, true, true]);
        // Asked for just now, so it outlives the other.
        tokio::time::advance(Duration::from_secs(1)).await;
        assert!(compressed.has("m2"));
        shrink(&mut compressed.lock(), 80, 100);
        assert_eq!(["b1", "m2", "m3"].map(|version| compressed.has(version)), [true, true, false]);
    }

    #[tokio::test(start_paused = true)]
    async fn what_nobody_asks_for_and_what_a_deleted_account_had_goes() {
        let compressed = Compressed::default();
        compressed.put("alice", "a1", 10);
        compressed.put("bob", "b1", 10);
        tokio::time::advance(UNUSED - Duration::from_secs(1)).await;
        assert!(compressed.has("a1"));
        compressed.put("bob", "b2", 10);
        tokio::time::advance(Duration::from_secs(2)).await;
        compressed.drop_unused();
        assert_eq!(["a1", "b1", "b2"].map(|version| compressed.has(version)), [true, false, true]);
        compressed.forget("bob");
        assert_eq!(["a1", "b2"].map(|version| compressed.has(version)), [true, false]);
        assert_eq!(compressed.lock().len(), 1);
    }

    #[test]
    fn an_account_has_two_large_ones_under_way_and_others_go_on() {
        let mut kept = Kept::new();
        let mut begin = |account: &str, version: &str, large| begin(&mut kept, account, (version.into(), "br"), large).is_some();
        assert_eq!([begin("mallory", "1", true), begin("mallory", "2", true), begin("mallory", "3", true)], [true, true, false]);
        // The same again waits for the one under way.
        assert!(begin("mallory", "1", true) && begin("mallory", "small", false) && begin("bob", "4", true));
    }

    #[tokio::test]
    async fn many_at_once_get_the_same_body() {
        let compressed = Compressed::default();
        let document = Bytes::from("a document of a tile. ".repeat(10_000));
        let ask = || compressed.compress("alice", ("v".into(), "gzip"), document.clone());
        let (one, other, third) = tokio::join!(ask(), ask(), ask());
        let one = one.unwrap();
        // One compression, whose bytes all of them share.
        assert!([other, third].iter().all(|made| made.as_ref().unwrap().as_ptr() == one.as_ptr()));
    }
}
