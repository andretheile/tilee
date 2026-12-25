//! The page as it is built (`shell/dist`): its files, which are the same for everybody, and the document that the hub
//! fills for each.

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::SystemTime;

use aws_lc_rs::digest::{SHA256, digest};
use axum::body::Bytes;
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse as _, Response};
use base64::Engine as _;
use base64::prelude::BASE64_URL_SAFE_NO_PAD;
use tokio::fs;

use crate::negotiate::{etag, holds, text, wanted_encodings};

/// Only here do the names have the hash of what is in the file, so that anybody may keep it for a year.
const HASHED: &str = "/assets/";
const FOR_A_YEAR: HeaderValue = HeaderValue::from_static("public, max-age=31536000, immutable");
const ASK_AGAIN: HeaderValue = HeaderValue::from_static("no-cache");

/// The folder with the page's files. A file is read once and kept for as long as it is the same on the disk, so that a
/// page which is built again is there without a new start.
pub struct Build {
    folder: PathBuf,
    files: Mutex<HashMap<PathBuf, Arc<File>>>,
    /// Those that no build has, as what is in them is the operator's to say.
    made: HashMap<&'static str, (&'static str, Arc<File>)>,
}

/// The page's own document.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Document {
    pub html: Arc<str>,
    /// Names the whole build, as the document names every file of it by what is in it.
    pub build: String,
}

struct File {
    /// By what it is known that nobody changed it.
    changed: (Option<SystemTime>, u64),
    bytes: Bytes,
    /// Names what is in it.
    version: String,
    /// The same, compressed, where that lies beside it.
    smaller: Vec<(&'static str, Bytes)>,
}

impl Build {
    #[must_use]
    pub fn new(folder: PathBuf) -> Self {
        Self { folder, files: Mutex::default(), made: HashMap::new() }
    }

    /// Has another file at `path`, with these bytes.
    #[must_use]
    pub fn and(mut self, path: &'static str, media_type: &'static str, bytes: impl Into<Bytes>) -> Self {
        self.made.insert(path, (media_type, Arc::new(File::new((None, 0), bytes.into(), Vec::new()))));
        self
    }

    #[must_use]
    pub fn folder(&self) -> &Path {
        &self.folder
    }

    /// The page's document; `None` while there is none in the folder.
    pub async fn document(&self) -> io::Result<Option<Document>> {
        let html = match fs::read(self.folder.join("index.html")).await {
            Ok(html) => html,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        };
        let mut build = BASE64_URL_SAFE_NO_PAD.encode(digest(&SHA256, &html));
        build.truncate(16);
        Ok(Some(Document { html: String::from_utf8_lossy(&html).into(), build }))
    }

    /// The file that a request asks for, with `headers` beside its own ones; `None` when it is for no file of the build.
    pub async fn file(&self, request: &Parts, headers: &HeaderMap) -> Option<Response> {
        if request.method != Method::GET && request.method != Method::HEAD {
            return None;
        }
        let path = request.uri.path();
        let (kind, file) = match self.made.get(path) {
            Some((media_type, file)) => (Kind { media_type, compressed: false, in_pieces: false }, Arc::clone(file)),
            None => {
                let kind = kind_of(path)?;
                let file = self.read(&path[1..], &kind).await?;
                (kind, file)
            }
        };
        let mut headers = headers.clone();
        headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(kind.media_type));
        headers.insert(header::CACHE_CONTROL, if path.starts_with(HASHED) { FOR_A_YEAR } else { ASK_AGAIN });
        Some(file.answer(&request.headers, headers, &kind))
    }

    async fn read(&self, path: &str, kind: &Kind) -> Option<Arc<File>> {
        let place = self.folder.join(path);
        let about = fs::metadata(&place).await.ok().filter(std::fs::Metadata::is_file)?;
        let changed = (about.modified().ok(), about.len());
        let kept = self.files.lock().unwrap_or_else(PoisonError::into_inner).get(&place).cloned();
        if let Some(kept) = kept.filter(|kept| kept.changed == changed) {
            return Some(kept);
        }
        let bytes = Bytes::from(fs::read(&place).await.ok()?);
        let mut smaller = Vec::new();
        if kind.compressed {
            for (encoding, ending) in [("zstd", "zst"), ("br", "br"), ("gzip", "gz")] {
                let mut beside = place.clone().into_os_string();
                beside.push(".");
                beside.push(ending);
                if let Some(made) = fs::read(beside).await.ok().filter(|made| made.len() < bytes.len()) {
                    smaller.push((encoding, made.into()));
                }
            }
        }
        let file = Arc::new(File::new(changed, bytes, smaller));
        self.files.lock().unwrap_or_else(PoisonError::into_inner).insert(place, Arc::clone(&file));
        Some(file)
    }
}

struct Kind {
    media_type: &'static str,
    /// It may lie compressed beside itself (`shell/scripts/precompress.mjs`).
    compressed: bool,
    /// A film is asked for in pieces, and Safari plays none that does not come so.
    in_pieces: bool,
}

/// What a file at `path` is; `None` for an address that is no file of the build, whatever lies there.
fn kind_of(path: &str) -> Option<Kind> {
    let plain = |part: &str| !part.is_empty() && !part.starts_with('.') && part.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.~".contains(&b));
    if path == "/index.html" || path.starts_with("/api/") || !path.strip_prefix('/')?.split('/').all(plain) {
        return None;
    }
    let kind = |media_type, compressed| Some(Kind { media_type, compressed, in_pieces: false });
    match path.rsplit_once('.')?.1 {
        "js" => kind("text/javascript; charset=utf-8", true),
        "css" => kind("text/css; charset=utf-8", true),
        "json" => kind("application/json; charset=utf-8", true),
        "svg" => kind("image/svg+xml", true),
        "txt" => kind("text/plain; charset=utf-8", true),
        "png" => kind("image/png", false),
        "jpg" => kind("image/jpeg", false),
        "ico" => kind("image/x-icon", false),
        "woff2" => kind("font/woff2", false),
        "mp4" => Some(Kind { media_type: "video/mp4", compressed: false, in_pieces: true }),
        _ => None,
    }
}

impl File {
    fn new(changed: (Option<SystemTime>, u64), bytes: Bytes, smaller: Vec<(&'static str, Bytes)>) -> Self {
        let version = digest(&SHA256, &bytes).as_ref()[..12].iter().map(|byte| format!("{byte:02x}")).collect();
        Self { changed, bytes, version, smaller }
    }

    fn answer(&self, asked: &HeaderMap, mut headers: HeaderMap, kind: &Kind) -> Response {
        let (mut encoding, mut bytes) = (None, &self.bytes);
        if kind.compressed {
            headers.insert(header::VARY, HeaderValue::from_static("Accept-Encoding"));
            let wanted = wanted_encodings(&text(asked, &header::ACCEPT_ENCODING));
            if let Some((name, smaller)) = wanted.iter().find_map(|wanted| self.smaller.iter().find(|(name, _)| name == wanted)) {
                headers.insert(header::CONTENT_ENCODING, HeaderValue::from_static(name));
                (encoding, bytes) = (Some(*name), smaller);
            }
        }
        let etag = etag(&self.version, encoding);
        if let Ok(etag) = HeaderValue::try_from(&etag) {
            headers.insert(header::ETAG, etag);
        }
        if holds(&text(asked, &header::IF_NONE_MATCH), &etag) {
            return (StatusCode::NOT_MODIFIED, headers).into_response();
        }
        if !kind.in_pieces {
            return (headers, bytes.clone()).into_response();
        }
        headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
        // A piece of a file that has changed since would not fit the pieces the caller has.
        let same = asked.get(header::IF_RANGE).is_none_or(|held| held.as_bytes() == etag.as_bytes());
        let size = bytes.len();
        match if same { piece(&text(asked, &header::RANGE), size) } else { Piece::Whole } {
            Piece::Whole => (headers, bytes.clone()).into_response(),
            Piece::Of(start, end) => {
                let which = [(header::CONTENT_RANGE, format!("bytes {start}-{}/{size}", end - 1))];
                (StatusCode::PARTIAL_CONTENT, headers, which, bytes.slice(start..end)).into_response()
            }
            Piece::None => (StatusCode::RANGE_NOT_SATISFIABLE, headers, [(header::CONTENT_RANGE, format!("bytes */{size}"))]).into_response(),
        }
    }
}

#[derive(Debug, PartialEq)]
enum Piece {
    Whole,
    /// From the first byte to before the second.
    Of(usize, usize),
    /// It would begin after the file's end.
    None,
}

/// What a `Range` asks for of `size` bytes: the whole file for none, for several, and for what is not a range
/// (RFC 9110, 14.2).
fn piece(range: &str, size: usize) -> Piece {
    let Some((unit, asked)) = range.trim().split_once('=') else { return Piece::Whole };
    let Some((first, last)) = asked.split_once('-') else { return Piece::Whole };
    let number = |text: &str| if text.bytes().all(|b| b.is_ascii_digit()) { Some(text.parse::<usize>().unwrap_or(usize::MAX)) } else { None };
    let (Some(from), Some(to)) = (number(first), number(last)) else { return Piece::Whole };
    if !unit.eq_ignore_ascii_case("bytes") || (first.is_empty() && last.is_empty()) {
        return Piece::Whole;
    }
    if first.is_empty() {
        // "-500": the last 500.
        return if to == 0 || size == 0 { Piece::None } else { Piece::Of(size.saturating_sub(to), size) };
    }
    if !last.is_empty() && to < from {
        return Piece::Whole;
    }
    if from >= size { Piece::None } else { Piece::Of(from, if last.is_empty() { size } else { to.saturating_add(1).min(size) }) }
}

#[cfg(test)]
mod tests {
    use axum::body::to_bytes;
    use axum::http::Request;

    use super::*;

    #[test]
    fn a_range_is_a_piece_the_whole_or_after_the_end() {
        for (range, wanted) in [
            ("bytes=0-1", Piece::Of(0, 2)),
            ("bytes=3-", Piece::Of(3, 10)),
            ("BYTES=-4", Piece::Of(6, 10)),
            ("bytes=8-99999999999999999999999", Piece::Of(8, 10)),
            ("bytes=-99", Piece::Of(0, 10)),
            ("bytes=10-", Piece::None),
            ("bytes=-0", Piece::None),
            ("bytes=0-1,4-5", Piece::Whole),
            ("bytes=5-2", Piece::Whole),
            ("bytes=-", Piece::Whole),
            ("bytes=+1-2", Piece::Whole),
            ("lines=1-2", Piece::Whole),
            ("", Piece::Whole),
        ] {
            assert_eq!(piece(range, 10), wanted, "{range}");
        }
        assert_eq!(piece("bytes=0-", 0), Piece::None);
    }

    #[test]
    fn only_a_plain_address_is_a_file() {
        for path in ["/assets/index-aB_1.js", "/assets/shared~Wall~Board-aB1.js", "/icon-192.png", "/sw.js"] {
            assert!(kind_of(path).is_some(), "{path}");
        }
        for path in [
            "/",
            "/index.html",
            "/ann",
            "/../etc/a.txt",
            "/assets/../a.js",
            "/assets//a.js",
            "/.env.txt",
            "/a%2e.js",
            "/a.js/",
            "/a.js.br",
            "/api/a.json",
            "/a.html",
            "a.js",
            "/a\\b.js",
        ] {
            assert!(kind_of(path).is_none(), "{path}");
        }
    }

    struct Folder(tempfile::TempDir, Build);

    impl Folder {
        fn new() -> Self {
            let folder = tempfile::tempdir().unwrap();
            std::fs::create_dir(folder.path().join("assets")).unwrap();
            let build = Build::new(folder.path().to_owned());
            Self(folder, build)
        }

        fn has(&self, path: &str, bytes: &[u8]) {
            std::fs::write(self.0.path().join(path), bytes).unwrap();
        }

        /// The status, some headers and the body.
        async fn asks(&self, path: &str, asked: &[(&'static str, &str)]) -> (u16, HeaderMap, Bytes) {
            let mut request = Request::builder().uri(path);
            for (name, value) in asked {
                request = request.header(*name, *value);
            }
            let ours = HeaderMap::from_iter([(header::REFERRER_POLICY, HeaderValue::from_static("same-origin"))]);
            let answer = self.1.file(&request.body(()).unwrap().into_parts().0, &ours).await.unwrap();
            let (parts, body) = answer.into_parts();
            assert_eq!(parts.headers[header::REFERRER_POLICY], "same-origin");
            (parts.status.as_u16(), parts.headers, to_bytes(body, 100_000).await.unwrap())
        }
    }

    #[tokio::test]
    async fn a_file_goes_as_small_as_the_browser_takes_it_and_only_once() {
        let folder = Folder::new();
        let whole = b"console.log('tilee');".repeat(50);
        folder.has("assets/a-1.js", &whole);
        folder.has("assets/a-1.js.br", b"as brotli");
        folder.has("assets/a-1.js.zst", &whole);
        let (status, headers, body) = folder.asks("/assets/a-1.js", &[("accept-encoding", "gzip, br, zstd")]).await;
        // What is compressed and no smaller is not used.
        assert_eq!((status, &body[..], &headers[header::CONTENT_ENCODING]), (200, &b"as brotli"[..], &HeaderValue::from_static("br")));
        assert_eq!((&headers[header::CACHE_CONTROL], &headers[header::VARY]), (&FOR_A_YEAR, &HeaderValue::from_static("Accept-Encoding")));
        assert_eq!(headers[header::CONTENT_TYPE], "text/javascript; charset=utf-8");
        let etag = headers[header::ETAG].to_str().unwrap().to_owned();
        assert!(etag.len() == 29 && etag.ends_with("-br\""), "{etag}");

        let (status, headers, body) = folder.asks("/assets/a-1.js", &[("accept-encoding", "br"), ("if-none-match", &etag)]).await;
        assert_eq!((status, body.len(), headers[header::ETAG].to_str().unwrap()), (304, 0, etag.as_str()));
        let (status, headers, body) = folder.asks("/assets/a-1.js", &[("if-none-match", &etag)]).await;
        assert_eq!((status, body.len(), headers.contains_key(header::CONTENT_ENCODING)), (200, whole.len(), false));
    }

    #[tokio::test]
    async fn a_film_comes_in_pieces() {
        let folder = Folder::new();
        folder.has("film.mp4", b"0123456789");
        let (status, headers, body) = folder.asks("/film.mp4", &[("range", "bytes=2-4")]).await;
        assert_eq!((status, &body[..], &headers[header::CONTENT_RANGE]), (206, &b"234"[..], &HeaderValue::from_static("bytes 2-4/10")));
        let etag = headers[header::ETAG].to_str().unwrap().to_owned();
        assert_eq!(folder.asks("/film.mp4", &[("range", "bytes=2-4"), ("if-range", &etag)]).await.0, 206);
        assert_eq!(folder.asks("/film.mp4", &[("range", "bytes=2-4"), ("if-range", "\"older\"")]).await.0, 200);
        let (status, headers, _) = folder.asks("/film.mp4", &[("range", "bytes=10-")]).await;
        assert_eq!((status, &headers[header::CONTENT_RANGE]), (416, &HeaderValue::from_static("bytes */10")));
        let (status, headers, body) = folder.asks("/film.mp4", &[]).await;
        assert_eq!((status, body.len(), &headers[header::ACCEPT_RANGES], &headers[header::CACHE_CONTROL]), (200, 10, &HeaderValue::from_static("bytes"), &ASK_AGAIN));
    }

    #[tokio::test]
    async fn a_file_that_the_hub_makes_is_one_of_them() {
        let mut folder = Folder::new();
        folder.1 = Build::new(folder.0.path().to_owned()).and("/manifest.webmanifest", "application/manifest+json", "{}");
        let (status, headers, body) = folder.asks("/manifest.webmanifest", &[("accept-encoding", "br")]).await;
        assert_eq!((status, &body[..], &headers[header::CONTENT_TYPE]), (200, &b"{}"[..], &HeaderValue::from_static("application/manifest+json")));
        assert_eq!((&headers[header::CACHE_CONTROL], headers.contains_key(header::CONTENT_ENCODING)), (&ASK_AGAIN, false));
        let etag = headers[header::ETAG].to_str().unwrap().to_owned();
        assert_eq!(folder.asks("/manifest.webmanifest", &[("if-none-match", &etag)]).await.0, 304);
    }

    #[tokio::test]
    async fn a_new_build_is_there_at_once() {
        let folder = Folder::new();
        assert_eq!(folder.1.document().await.unwrap(), None);
        folder.has("index.html", b"<head>one</head>");
        folder.has("sw.js", b"one");
        let first = folder.1.document().await.unwrap().unwrap();
        assert_eq!((&*first.html, first.build.len()), ("<head>one</head>", 16));
        assert_eq!(&folder.asks("/sw.js", &[]).await.2[..], b"one");
        folder.has("index.html", b"<head>two!</head>");
        folder.has("sw.js", b"two!");
        assert_ne!(folder.1.document().await.unwrap().unwrap().build, first.build);
        assert_eq!(&folder.asks("/sw.js", &[]).await.2[..], b"two!");
        std::fs::remove_file(folder.0.path().join("sw.js")).unwrap();
        assert!(folder.1.file(&Request::get("/sw.js").body(()).unwrap().into_parts().0, &HeaderMap::new()).await.is_none());
    }
}
