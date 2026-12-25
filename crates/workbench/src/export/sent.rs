//! What a workspace sends for an archive: a line of JSON that says which files there are, and then their bytes, one after the
//! other. Its software can be anybody's, so every name and every size is looked at before anything is used.

use axum::body::Bytes;
use axum::http::StatusCode;
use serde::Deserialize;
use tilee_kit::{Answer, Refusal};
use tilee_rules::tile_files::{ARCHIVE_MAX_BYTES, Fault, Files};

use super::File;
use super::readme::{Left, Why, shown};

/// The first line, whose files are looked at before one byte of them is.
const LINE_MOST: usize = 256 * 1024;
/// All of it.
pub(super) const MOST: usize = LINE_MOST + ARCHIVE_MAX_BYTES as usize + 1;

/// The files of the board at its newest commit and those that were left out, or why there are none, as the workspace says it.
pub(super) type Answered = Result<(Vec<File>, Left), String>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Line {
    version: u8,
    error: Option<String>,
    files: Option<Vec<Listed>>,
    #[serde(default)]
    left: Vec<LeftOut>,
    #[serde(default)]
    left_more: u32,
}

#[derive(Deserialize)]
struct Listed {
    path: String,
    size: u64,
    #[serde(default)]
    exec: bool,
}

#[derive(Deserialize)]
struct LeftOut {
    path: String,
    why: Why,
}

pub(super) fn read(mut body: Bytes) -> Answer<Answered> {
    let end = body.iter().take(LINE_MOST + 1).position(|byte| *byte == b'\n');
    let end = end.ok_or_else(|| invalid(format!("the body starts with one line of JSON of at most {LINE_MOST} bytes, then the files' bytes")))?;
    let line = body.split_to(end + 1);
    let Line { version, error, files, left: named, left_more } = serde_json::from_slice(&line).map_err(|error| invalid(format!("the first line of the body: {error}")))?;
    if version != 1 {
        return Err(invalid("version must be 1"));
    }
    if let Some(error) = error {
        let why = shown(&error, 300);
        return Ok(Err(if why.is_empty() { "the workspace could not read its files".to_owned() } else { why }));
    }
    let listed = files.ok_or_else(|| invalid("files must be a list of { \"path\", \"size\" }"))?;
    let mut taken = Files::for_archive();
    for (at, Listed { path, size, .. }) in listed.iter().enumerate() {
        taken.add(path, *size).map_err(|fault| match fault {
            Fault::Name(_) | Fault::SameName => invalid(format!("files[{at}], \"{}\": {fault}", shown(path, 120))),
            Fault::TooLarge => too_large("a file has more than 5 MB"),
            Fault::TooMany => too_large("at most 2000 files"),
            Fault::TooMuch => too_large("the files have more than 32 MB together"),
        })?;
    }
    let bytes = listed.iter().map(|file| file.size).sum::<u64>();
    if bytes != body.len() as u64 {
        return Err(invalid(format!("the files' sizes add up to {bytes} bytes, and {} follow the first line", body.len())));
    }
    let files = listed.into_iter().map(|Listed { path, size, exec }| File { path, bytes: body.split_to(size as usize), executable: exec });
    let files = files.collect();
    let mut left = Left::and_more(left_more);
    named.iter().for_each(|file| left.add(&file.path, file.why));
    Ok(Ok((files, left)))
}

/// Says of a body that is too large what it is.
pub(super) fn refused(refusal: Refusal) -> Refusal {
    if refusal.code() == "payload_too_large" { too_large("the files have more than 32 MB together") } else { refusal }
}

fn invalid(message: impl Into<String>) -> Refusal {
    Refusal::invalid("invalid_export", message.into())
}

fn too_large(message: &'static str) -> Refusal {
    Refusal::new(StatusCode::PAYLOAD_TOO_LARGE, "export_too_large", message)
}
