//! The files of the page's build (`shell/dist`), which are the same for everyone and answered here without
//! the hub. What the hub makes itself it keeps: the page's own document, the manifest, and every refusal.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use aws_lc_rs::digest;
use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper::header::{self, HeaderMap, HeaderName, HeaderValue};
use hyper::{Method, Request, Response, StatusCode};
use serde::Deserialize;

use crate::pass::{AnswerBody, never};

/// The build, as the hub says it on the link.
#[derive(Debug, Deserialize)]
pub struct Shell {
    pub folder: PathBuf,
    /// The `Host` headers the files are answered on; the hub refuses or redirects the others.
    pub hosts: Vec<String>,
    /// What every answer for the page carries.
    pub headers: Vec<(String, String)>,
}

/// Only here do the names carry their content's hash (Vite's build), so that anyone may keep them for a year.
const HASHED: &str = "/assets/";
const FOR_A_YEAR: HeaderValue = HeaderValue::from_static("public, max-age=31536000, immutable");
const ASK_AGAIN: HeaderValue = HeaderValue::from_static("no-cache");

/// The encodings a file may lie beside itself in (`shell/scripts/precompress.mjs`), the best first.
const ENCODINGS: [(&str, &str); 3] = [("zstd", "zst"), ("br", "br"), ("gzip", "gz")];

#[derive(Clone)]
pub struct Files(Arc<Known>);

struct Known {
    folder: PathBuf,
    hosts: Vec<String>,
    headers: HeaderMap,
}

impl Files {
    pub fn new(shell: Shell) -> anyhow::Result<Self> {
        let mut headers = HeaderMap::new();
        for (name, value) in shell.headers {
            headers.insert(HeaderName::try_from(name)?, HeaderValue::try_from(value)?);
        }
        Ok(Self(Arc::new(Known { folder: shell.folder, hosts: shell.hosts, headers })))
    }

    /// The answer when `request` is for a file of the build, else none: then it is the hub's.
    pub async fn answer<B>(&self, request: &Request<B>) -> Option<Response<AnswerBody>> {
        if request.method() != Method::GET && request.method() != Method::HEAD {
            return None;
        }
        let host = request.headers().get(header::HOST)?.to_str().ok()?.to_ascii_lowercase();
        let path = request.uri().path();
        let kind = kind_of(path)?;
        if !self.0.hosts.contains(&host) {
            return None;
        }
        let encodings = if kind.compressed { wanted_encodings(&text(request.headers(), &header::ACCEPT_ENCODING)) } else { Vec::new() };
        let file = self.0.folder.join(&path[1..]);
        let read = tokio::task::spawn_blocking(move || File::read(&file, &encodings)).await.ok()?.ok()?;
        let mut headers = self.0.headers.clone();
        headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(kind.media_type));
        headers.insert(header::CACHE_CONTROL, if path.starts_with(HASHED) { FOR_A_YEAR } else { ASK_AGAIN });
        if kind.compressed {
            headers.insert(header::VARY, HeaderValue::from_static("Accept-Encoding"));
        }
        Some(read.answer(request.headers(), headers, kind.in_pieces))
    }
}

struct Kind {
    media_type: &'static str,
    /// It may lie compressed beside itself.
    compressed: bool,
    /// A film is asked for in pieces, and Safari plays none that does not come so.
    in_pieces: bool,
}

/// What a file at `path` is; none for an address that is no file of the build, whatever lies there.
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

struct File {
    body: Bytes,
    encoding: Option<&'static str>,
    /// Names the file's content and the encoding it is sent in.
    etag: String,
}

impl File {
    fn read(file: &Path, encodings: &[(&'static str, &'static str)]) -> io::Result<Self> {
        let whole = fs::read(file)?;
        let digest = digest::digest(&digest::SHA256, &whole);
        let version: String = digest.as_ref()[..12].iter().map(|byte| format!("{byte:02x}")).collect();
        let smaller = encodings.iter().find_map(|(name, suffix)| {
            let mut beside = file.as_os_str().to_owned();
            beside.push(".");
            beside.push(suffix);
            fs::read(beside).ok().filter(|body| body.len() < whole.len()).map(|body| (name, body))
        });
        Ok(match smaller {
            Some((&name, body)) => Self { body: body.into(), encoding: Some(name), etag: format!("\"{version}-{name}\"") },
            None => Self { body: whole.into(), encoding: None, etag: format!("\"{version}\"") },
        })
    }

    fn answer(self, asked: &HeaderMap, mut headers: HeaderMap, in_pieces: bool) -> Response<AnswerBody> {
        if let Some(encoding) = self.encoding {
            headers.insert(header::CONTENT_ENCODING, HeaderValue::from_static(encoding));
        }
        headers.insert(header::ETAG, HeaderValue::try_from(&self.etag).expect("an ETag is plain text"));
        if holds(&text(asked, &header::IF_NONE_MATCH), &self.etag) {
            return whole(StatusCode::NOT_MODIFIED, headers, Bytes::new());
        }
        if !in_pieces {
            return whole(StatusCode::OK, headers, self.body);
        }
        headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
        // A piece of a file that has changed since would not fit the pieces the caller has.
        let same = asked.get(header::IF_RANGE).is_none_or(|held| held.as_bytes() == self.etag.as_bytes());
        let size = self.body.len();
        match if same { piece(&text(asked, &header::RANGE), size) } else { Piece::Whole } {
            Piece::Whole => whole(StatusCode::OK, headers, self.body),
            Piece::Of(start, end) => {
                headers.insert(header::CONTENT_RANGE, HeaderValue::try_from(format!("bytes {start}-{}/{size}", end - 1)).expect("numbers"));
                whole(StatusCode::PARTIAL_CONTENT, headers, self.body.slice(start..end))
            }
            Piece::None => {
                headers.insert(header::CONTENT_RANGE, HeaderValue::try_from(format!("bytes */{size}")).expect("a number"));
                whole(StatusCode::RANGE_NOT_SATISFIABLE, headers, Bytes::new())
            }
        }
    }
}

fn whole(status: StatusCode, headers: HeaderMap, body: Bytes) -> Response<AnswerBody> {
    let mut response = Response::new(Full::from(body).map_err(never).boxed());
    *response.status_mut() = status;
    *response.headers_mut() = headers;
    response
}

/// All values of a header, as one list.
fn text(headers: &HeaderMap, name: &HeaderName) -> String {
    headers.get_all(name).iter().filter_map(|value| value.to_str().ok()).collect::<Vec<_>>().join(",")
}

/// The encodings an `Accept-Encoding` takes (RFC 9110, 12.5.3), the one with the most weight first, and
/// among equals the first of ours.
fn wanted_encodings(accepts: &str) -> Vec<(&'static str, &'static str)> {
    let weights: Vec<(String, f32)> = accepts
        .split(',')
        .map(|part| {
            let mut words = part.split(';').map(str::trim);
            let name = words.next().unwrap_or_default().to_ascii_lowercase();
            let weight = words.find_map(|word| word.split_once('=').filter(|(key, _)| key.trim().eq_ignore_ascii_case("q"))).map(|(_, value)| value.trim().parse());
            (if name == "x-gzip" { "gzip".into() } else { name }, weight.and_then(Result::ok).unwrap_or(1.0))
        })
        .collect();
    let weight = |name: &str| weights.iter().rfind(|(named, _)| named == name).map(|(_, weight)| *weight);
    let mut wanted: Vec<_> = ENCODINGS.map(|encoding| (encoding, weight(encoding.0).or_else(|| weight("*")).unwrap_or(0.0))).into();
    wanted.retain(|(_, weight)| *weight > 0.0);
    wanted.sort_by(|(_, one), (_, other)| other.total_cmp(one));
    wanted.into_iter().map(|(encoding, _)| encoding).collect()
}

/// Whether an `If-None-Match` names `etag` (RFC 9110, 13.1.2).
fn holds(held: &str, etag: &str) -> bool {
    held.trim() == "*" || held.split(',').any(|one| one.trim().trim_start_matches("W/") == etag)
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
    use super::*;

    #[test]
    fn the_encoding_with_the_most_weight_comes_first() {
        for (accepts, wanted) in [
            ("gzip, deflate, br, zstd", "zstd br gzip"),
            ("br, gzip", "br gzip"),
            ("gzip;q=1.0, br;q=0.5", "gzip br"),
            ("zstd;q=0, *", "br gzip"),
            ("x-gzip", "gzip"),
            ("br ; Q = 0.1, gzip;q=0.2", "gzip br"),
            ("identity", ""),
            ("*;q=0", ""),
            ("", ""),
        ] {
            let names: Vec<_> = wanted_encodings(accepts).into_iter().map(|(name, _)| name).collect();
            assert_eq!(names.join(" "), wanted, "{accepts}");
        }
    }

    #[test]
    fn a_version_the_caller_holds_is_known() {
        for held in ["\"a\"", "W/\"a\"", "\"b\", \"a\"", "*"] {
            assert!(holds(held, "\"a\""), "{held}");
        }
        assert!(!holds("\"b\"", "\"a\"") && !holds("", "\"a\""));
    }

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
}
