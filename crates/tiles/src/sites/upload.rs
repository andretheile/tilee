//! What a workspace sends of a site: a line of JSON that says what comes, and after it the bytes of all files, one after
//! the other.

use axum::http::StatusCode;
use serde_json::Value;
use tilee_kit::{Answer, Refusal};
use tilee_rules::site::{Fault, MAX_BYTES, Manifest, Site};

const FIRST_LINE: usize = 256 * 1024;
/// More than any site needs.
pub const MOST: usize = MAX_BYTES as usize + FIRST_LINE + 1;

/// A site that may be kept.
pub struct Upload<'a> {
    /// The commit it is of; for a draft, the one it was made on.
    pub commit: Option<String>,
    /// The workspace's own hash of what it sent, by which it knows that nothing changed.
    pub hash: String,
    pub manifest: Manifest,
    pub files: Vec<(String, &'a [u8])>,
}

impl<'a> Upload<'a> {
    pub fn read(body: &'a [u8]) -> Answer<Self> {
        let end = body.iter().take(FIRST_LINE + 1).position(|byte| *byte == b'\n');
        let (first, mut rest) = match end {
            Some(end) => (&body[..end], &body[end + 1..]),
            None => return Err(wrong(format!("the body starts with one line of JSON of at most {FIRST_LINE} bytes, then the files' bytes"))),
        };
        let first: Value = serde_json::from_slice(first).map_err(|_| wrong("the first line of the body must be JSON"))?;
        if !first.is_object() {
            return Err(wrong(r#"the first line must be { "version": 1, "commit", "hash", "site", "files": [{ "path", "size" }] }"#));
        }
        if first["version"] != 1 {
            return Err(wrong("version must be 1"));
        }
        let commit = match &first["commit"] {
            Value::Null => None,
            Value::String(commit) if commit.is_empty() => None,
            Value::String(commit) if is_hex(commit, 4, 64) => Some(commit.clone()),
            _ => return Err(wrong("commit must be a commit sha")),
        };
        let hash = first["hash"].as_str().filter(|hash| is_hex(hash, 16, 128)).ok_or_else(|| wrong("hash must be the hex of a hash of the site"))?;
        let manifest = first["site"].as_str().ok_or_else(|| wrong("site must be the text of site.json"))?;
        let listed = first["files"].as_array().ok_or_else(|| wrong(r#"files must be a list of { "path", "size" }"#))?;
        let mut sizes = Vec::with_capacity(listed.len());
        for (at, file) in listed.iter().enumerate() {
            let file = file["path"].as_str().zip(file["size"].as_u64());
            sizes.push(file.ok_or_else(|| wrong(format!(r#"files[{at}] must be {{ "path", "size" }}"#)))?);
        }
        let Site { manifest, .. } = Site::read(sizes.iter().copied(), Some(manifest)).map_err(|fault| refusal(&fault))?;
        let mut files = Vec::with_capacity(sizes.len());
        let (all, there) = (sizes.iter().map(|(_, size)| size).sum::<u64>(), rest.len());
        let do_not_fit = || wrong(format!("the files' sizes add up to {all} bytes, and {there} follow the first line"));
        for (path, size) in sizes {
            let (file, others) = usize::try_from(size).ok().and_then(|size| rest.split_at_checked(size)).ok_or_else(do_not_fit)?;
            files.push((path.to_owned(), file));
            rest = others;
        }
        if !rest.is_empty() {
            return Err(do_not_fit());
        }
        Ok(Self { commit, hash: hash.to_owned(), manifest, files })
    }
}

/// The rules say what is wrong with a site, and whether there is only too much of it.
fn refusal(fault: &Fault) -> Refusal {
    let status = if fault.is_size() { StatusCode::PAYLOAD_TOO_LARGE } else { StatusCode::BAD_REQUEST };
    Refusal::new(status, fault.code(), fault.to_string())
}

fn wrong(what: impl Into<std::borrow::Cow<'static, str>>) -> Refusal {
    Refusal::invalid("invalid_body", what)
}

fn is_hex(text: &str, least: usize, most: usize) -> bool {
    (least..=most).contains(&text.len()) && text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}
