//! The tiles' documents, compressed here. The hub decides at every request whether the caller may have a
//! document and which version it is, and names that version in its `ETag`; to it, this is a cache that asks
//! again every time. So the front adds to a request the version it keeps for that address, and a "not
//! modified" from the hub is then answered from here, without the hub making the document again.
//!
//! Each version is compressed once per encoding, however many ask for it at the same moment. What is kept is
//! bounded, in all and per account, and goes when nobody asked for it for an hour or its account is deleted.

use std::collections::HashMap;
use std::io::{self, Write as _};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use bytes::Bytes;
use http_body_util::BodyExt;
use hyper::header::{self, HeaderName, HeaderValue};
use hyper::{Method, Request, Response, StatusCode};
use tokio::sync::OnceCell;
use tokio::time::Instant;

use crate::negotiate::{etag, text, versions, wanted_encodings};
use crate::pass::{AnswerBody, unanswered, whole};

/// In the hub's answer: a document, and the account it is counted for.
const DOCUMENT: HeaderName = HeaderName::from_static("tilee-document");
const HTML: HeaderValue = HeaderValue::from_static("text/html; charset=utf-8");

/// Below this a document goes as it is: the frame around it would eat what compressing saves.
const SMALLEST: usize = 512;
/// Compressing a larger one takes more than a moment, so one account has at most `LARGE_AT_ONCE` of them under
/// way. Its next one goes as it is, and leaves the processor to the others.
const LARGE: usize = 64 * 1024;
const LARGE_AT_ONCE: usize = 2;

const MOST_BYTES: usize = 32 * 1024 * 1024;
/// What one account's documents may take of `MOST_BYTES`.
const MOST_OF_AN_ACCOUNT: usize = MOST_BYTES / 8;
const MOST_ADDRESSES: usize = 4096;
/// What the hub's own addresses stay well below.
const LONGEST_ADDRESS: usize = 2048;
const UNUSED: Duration = Duration::from_secs(60 * 60);

#[derive(Clone, Default)]
pub struct Documents(Arc<Mutex<Kept>>);

#[derive(Default)]
struct Kept {
    bodies: HashMap<Name, Body>,
    /// The version each address served last.
    addresses: HashMap<String, Address>,
}

/// A version in an encoding.
type Name = (String, &'static str);

struct Body {
    account: String,
    used: Instant,
    /// Empty while it is compressed. `None` when that did not make it smaller.
    compressed: Arc<OnceCell<Option<Bytes>>>,
    large: bool,
}

struct Address {
    version: String,
    used: Instant,
}

impl Body {
    fn size(&self) -> usize {
        self.compressed.get().and_then(Option::as_ref).map_or(0, Bytes::len)
    }
}

/// A request on its way to the hub.
pub struct Asked {
    address: String,
    /// The caller's own `If-None-Match`.
    holds: String,
    encoding: Option<&'static str>,
    /// What the hub was told is kept here.
    kept: Option<(String, Bytes)>,
}

impl Documents {
    /// Tells the hub what the caller and this cache hold.
    pub fn ask<B>(&self, request: &mut Request<B>) -> Asked {
        let address = request.uri().path_and_query().map_or("/", |path| path.as_str()).to_owned();
        let holds = text(request.headers(), &header::IF_NONE_MATCH);
        // Only a whole answer is of use here.
        let accepts = if request.method() == Method::GET { text(request.headers(), &header::ACCEPT_ENCODING) } else { String::new() };
        let encoding = wanted_encodings(&accepts).first().copied();
        let kept = encoding.filter(|_| holds.trim() != "*").and_then(|encoding| self.lock().of(&address, encoding));
        if holds.trim() != "*" {
            let named = versions(&holds).map(|(version, _)| version).chain(kept.iter().map(|(version, _)| version.as_str()));
            let named = named.map(|version| etag(version, None)).collect::<Vec<_>>().join(", ");
            request.headers_mut().remove(header::IF_NONE_MATCH);
            if let Some(named) = Some(named).filter(|named| !named.is_empty()).and_then(|named| HeaderValue::try_from(named).ok()) {
                request.headers_mut().insert(header::IF_NONE_MATCH, named);
            }
        }
        Asked { address, holds, encoding, kept }
    }

    /// The hub's answer as the caller gets it.
    pub async fn answer(&self, asked: Asked, response: Response<AnswerBody>) -> Response<AnswerBody> {
        let (mut parts, body) = response.into_parts();
        let account = parts.headers.remove(DOCUMENT).and_then(|account| account.to_str().ok().map(str::to_owned));
        let version = parts.headers.get(header::ETAG).and_then(|tag| tag.to_str().ok()).map(|tag| tag.trim_matches('"').to_owned());
        let (Some(account), Some(version)) = (account, version) else {
            return Response::from_parts(parts, body);
        };
        parts.headers.insert(header::VARY, HeaderValue::from_static("Accept-Encoding"));
        let tag = |encoding| HeaderValue::try_from(etag(&version, encoding)).expect("it came in a header");

        if parts.status == StatusCode::NOT_MODIFIED {
            let theirs = versions(&asked.holds).find(|(held, _)| *held == version).and_then(|(_, tag)| HeaderValue::from_str(tag).ok());
            if let Some(theirs) = theirs {
                parts.headers.insert(header::ETAG, theirs);
                return Response::from_parts(parts, body);
            }
            let Some((_, kept)) = asked.kept.filter(|(kept, _)| *kept == version) else {
                return Response::from_parts(parts, body);
            };
            let encoding = asked.encoding.expect("something is kept only in an encoding");
            parts.headers.insert(header::ETAG, tag(Some(encoding)));
            parts.headers.insert(header::CONTENT_ENCODING, HeaderValue::from_static(encoding));
            parts.headers.insert(header::CONTENT_TYPE, HTML);
            return whole(StatusCode::OK, parts.headers, kept);
        }

        let Some(encoding) = asked.encoding.filter(|_| parts.status == StatusCode::OK) else {
            return Response::from_parts(parts, body);
        };
        let document = match body.collect().await {
            Ok(document) => document.to_bytes(),
            Err(_) => return unanswered(),
        };
        parts.headers.remove(header::CONTENT_LENGTH);
        let kept_by_nobody = asked.address.len() > LONGEST_ADDRESS || text(&parts.headers, &header::CACHE_CONTROL).contains("no-store");
        let compressed = if document.len() < SMALLEST {
            None
        } else if kept_by_nobody {
            compress(document.clone(), encoding).await
        } else {
            self.compressed(&account, asked.address, version.clone(), encoding, document.clone()).await
        };
        let Some(compressed) = compressed else {
            return whole(StatusCode::OK, parts.headers, document);
        };
        parts.headers.insert(header::ETAG, tag(Some(encoding)));
        parts.headers.insert(header::CONTENT_ENCODING, HeaderValue::from_static(encoding));
        whole(StatusCode::OK, parts.headers, compressed)
    }

    /// The document in `encoding`, compressed now or before; none when it goes as it is.
    async fn compressed(&self, account: &str, address: String, version: String, encoding: &'static str, document: Bytes) -> Option<Bytes> {
        let body = self.lock().body(account, address, (version, encoding), document.len() > LARGE)?;
        let documents = self.clone();
        // On a task of its own, which goes on when this caller leaves: others may wait for the same.
        let made = tokio::spawn(async move {
            let compressed = body.get_or_init(|| compress(document, encoding)).await.clone();
            documents.lock().shrink(MOST_BYTES, MOST_OF_AN_ACCOUNT);
            compressed
        });
        made.await.ok().flatten()
    }

    /// Drops what an account that is deleted has here.
    pub fn forget(&self, account: &str) {
        let mut kept = self.lock();
        let Kept { bodies, addresses } = &mut *kept;
        let gone: Vec<Name> = bodies.extract_if(|_, body| body.account == account).map(|(name, _)| name).collect();
        addresses.retain(|_, address| !gone.iter().any(|(version, _)| *version == address.version));
    }

    /// Drops what nobody asked for lately.
    pub fn drop_unused(&self) {
        let mut kept = self.lock();
        kept.bodies.retain(|_, body| body.used.elapsed() < UNUSED);
        kept.addresses.retain(|_, address| address.used.elapsed() < UNUSED);
    }

    fn lock(&self) -> MutexGuard<'_, Kept> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Kept {
    /// What is kept for an address in this encoding, with its version.
    fn of(&mut self, address: &str, encoding: &'static str) -> Option<(String, Bytes)> {
        let address = self.addresses.get_mut(address)?;
        let body = self.bodies.get_mut(&(address.version.clone(), encoding))?;
        let compressed = body.compressed.get()?.clone()?;
        body.used = Instant::now();
        address.used = body.used;
        Some((address.version.clone(), compressed))
    }

    /// Where a version's body is or will be; none when its account has enough under way.
    fn body(&mut self, account: &str, address: String, name: Name, large: bool) -> Option<Arc<OnceCell<Option<Bytes>>>> {
        let used = Instant::now();
        self.addresses.insert(address, Address { version: name.0.clone(), used });
        if self.addresses.len() > MOST_ADDRESSES {
            let oldest = self.addresses.iter().min_by_key(|(_, address)| address.used).map(|(address, _)| address.clone());
            oldest.and_then(|oldest| self.addresses.remove(&oldest));
        }
        if let Some(body) = self.bodies.get_mut(&name) {
            body.used = used;
            return Some(body.compressed.clone());
        }
        let under_way = self.bodies.values().filter(|body| body.large && body.account == account && !body.compressed.initialized()).count();
        if large && under_way >= LARGE_AT_ONCE {
            return None;
        }
        let compressed = Arc::new(OnceCell::new());
        self.bodies.insert(name, Body { account: account.into(), used, compressed: compressed.clone(), large });
        Some(compressed)
    }

    /// Drops the least recently used of an account that has more than its share, and then, while all together
    /// are too many, of the account that has most.
    fn shrink(&mut self, most: usize, most_of_an_account: usize) {
        loop {
            let mut accounts: HashMap<&str, usize> = HashMap::new();
            for body in self.bodies.values() {
                *accounts.entry(&body.account).or_default() += body.size();
            }
            let all: usize = accounts.values().sum();
            let Some((account, bytes)) = accounts.into_iter().max_by_key(|(_, bytes)| *bytes) else { return };
            if bytes <= most_of_an_account && all <= most {
                return;
            }
            let oldest = self.bodies.iter().filter(|(_, body)| body.account == account && body.size() > 0).min_by_key(|(_, body)| body.used).map(|(name, _)| name.clone());
            let Some(oldest) = oldest else { return };
            self.bodies.remove(&oldest);
        }
    }
}

/// The document in `encoding`, on a thread for such work; none when it would not be smaller.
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
    use super::*;

    impl Documents {
        fn put(&self, account: &str, version: &str, bytes: usize) {
            let body = self.lock().body(account, format!("/{version}"), (version.into(), "br"), false).unwrap();
            body.set(Some(vec![0; bytes].into())).unwrap();
        }

        fn has(&self, version: &str) -> bool {
            self.lock().of(&format!("/{version}"), "br").is_some()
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
        for encoding in crate::negotiate::ENCODINGS {
            assert_eq!(read(encoding), document.as_bytes(), "{encoding}");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn an_account_pushes_out_only_its_own_and_the_largest_goes_first() {
        let documents = Documents::default();
        for (account, version, bytes) in [("bob", "b1", 30), ("mallory", "m1", 40), ("mallory", "m2", 40), ("mallory", "m3", 40)] {
            documents.put(account, version, bytes);
            tokio::time::advance(Duration::from_secs(1)).await;
            documents.lock().shrink(200, 100);
        }
        assert_eq!(["b1", "m1", "m2", "m3"].map(|version| documents.has(version)), [true, false, true, true]);
        // Asked for just now, so it outlives the other.
        tokio::time::advance(Duration::from_secs(1)).await;
        assert!(documents.has("m2"));
        documents.lock().shrink(80, 100);
        assert_eq!(["b1", "m2", "m3"].map(|version| documents.has(version)), [true, true, false]);
    }

    #[tokio::test(start_paused = true)]
    async fn what_nobody_asks_for_and_what_a_deleted_account_had_goes() {
        let documents = Documents::default();
        documents.put("alice", "a1", 10);
        documents.put("bob", "b1", 10);
        tokio::time::advance(UNUSED - Duration::from_secs(1)).await;
        assert!(documents.has("a1"));
        documents.put("bob", "b2", 10);
        tokio::time::advance(Duration::from_secs(2)).await;
        documents.drop_unused();
        assert_eq!(["a1", "b1", "b2"].map(|version| documents.has(version)), [true, false, true]);
        documents.forget("bob");
        assert_eq!(["a1", "b2"].map(|version| documents.has(version)), [true, false]);
        let kept = documents.lock();
        assert_eq!((kept.bodies.len(), kept.addresses.len()), (1, 1));
    }

    #[tokio::test]
    async fn an_account_has_two_large_ones_under_way_and_others_go_on() {
        let documents = Documents::default();
        let begin = |account: &str, version: &str, large| documents.lock().body(account, "/".into(), (version.into(), "br"), large).is_some();
        assert_eq!([begin("mallory", "1", true), begin("mallory", "2", true), begin("mallory", "3", true)], [true, true, false]);
        // The same again waits for the one under way.
        assert!(begin("mallory", "1", true) && begin("mallory", "small", false) && begin("bob", "4", true));
    }

    #[tokio::test]
    async fn many_at_once_get_the_same_body() {
        let documents = Documents::default();
        let document = Bytes::from("a document of a tile. ".repeat(10_000));
        let ask = || documents.compressed("alice", "/".into(), "v".into(), "gzip", document.clone());
        let (one, other, third) = tokio::join!(ask(), ask(), ask());
        let one = one.unwrap();
        // One compression, whose bytes all of them share.
        assert!([other, third].iter().all(|made| made.as_ref().unwrap().as_ptr() == one.as_ptr()));
    }
}
