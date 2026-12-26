//! What sources send, until it is whole and checked.
//!
//! It comes from programs that the hub knows nothing of, as slowly and as much of it at once as they like. So whoever sends
//! something has to have a place for it first, of which there are only so many.

use std::collections::HashMap;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use axum::body::Bytes;
use axum::http::StatusCode;
use serde_json::json;
use tempfile::TempPath;
use tilee_check::{Refused, Site, Why, published_site, published_tile};
use tilee_kit::limits::Wait;
use tilee_kit::{Answer, Parts, Refusal, Sent, aside};
use tilee_rules::names::SourceVersion;
use tilee_rules::triggers::PublishKind;
use tilee_rules::{json, site};
use tokio::fs::File;
use tokio::io::AsyncWriteExt as _;

use super::counts::Counted;
use super::source::Source;

/// How much of one account may arrive at once.
const OF_ONE: usize = 2;
const TILE_MOST: usize = 8 * 1024 * 1024;
/// The line that a site begins with, which names its files.
const HEADER_MOST: usize = 256 * 1024;
const SITE_MOST: usize = site::MAX_BYTES as usize + HEADER_MOST + 1;

/// The most that somebody can publish at once of this.
pub(super) fn most(kind: PublishKind) -> usize {
    match kind {
        PublishKind::Tile => TILE_MOST,
        PublishKind::Site => SITE_MOST,
    }
}

/// The places for what arrives, in bytes of which each holds as many as may come.
pub(super) struct Room {
    all: usize,
    of_one: usize,
    /// By the accounts for which something arrives.
    held: Mutex<HashMap<Arc<str>, Vec<usize>>>,
}

impl Room {
    pub fn new(bytes: usize) -> Arc<Self> {
        // The largest that there is can always arrive.
        Arc::new(Self { all: bytes, of_one: (bytes / 4).max(SITE_MOST), held: Mutex::default() })
    }

    /// A place for this many bytes, or 503 `busy`.
    pub fn take(self: &Arc<Self>, account: &Arc<str>, bytes: usize) -> Answer<Place> {
        let mut held = self.held();
        let sum = |held: &[usize]| held.iter().sum::<usize>();
        let (of_one, of_all) = (held.get(account).map_or(&[][..], |held| &held[..]), held.values().map(|held| sum(held)).sum::<usize>());
        if of_one.len() >= OF_ONE || sum(of_one) + bytes > self.of_one || of_all + bytes > self.all {
            let message = "the hub takes in as many publishes as it can at once; publish again in a moment";
            return Err(Refusal::new(StatusCode::SERVICE_UNAVAILABLE, "busy", message).retry_after(Wait(Duration::from_secs(10))));
        }
        held.entry(Arc::clone(account)).or_default().push(bytes);
        Ok(Place { room: Arc::clone(self), account: Arc::clone(account), bytes })
    }

    fn held(&self) -> MutexGuard<'_, HashMap<Arc<str>, Vec<usize>>> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// It is free again when this is dropped.
pub(super) struct Place {
    room: Arc<Room>,
    account: Arc<str>,
    bytes: usize,
}

impl Drop for Place {
    fn drop(&mut self) {
        let mut held = self.room.held();
        let Some(of_one) = held.get_mut(&self.account) else { return };
        if let Some(at) = of_one.iter().position(|bytes| *bytes == self.bytes) {
            of_one.swap_remove(at);
        }
        if of_one.is_empty() {
            held.remove(&self.account);
        }
    }
}

/// Something published that waits for its workspace: on the disk, as that may take minutes. It is gone when this is dropped.
pub(super) struct Parcel {
    pub version: SourceVersion,
    /// What the workspace fetches.
    pub file: TempPath,
    /// What the tile is to hold once the workspace has it, which stays here.
    pub data: Option<TempPath>,
}

/// Where they lie.
pub(super) struct Shelf(PathBuf);

impl Shelf {
    /// Below the hub's data folder. What was on its way when the hub stopped is no more: its sources publish it again.
    pub fn new(data: &Path) -> io::Result<Self> {
        let folder = data.join("publish");
        tilee_disk::start_anew(&folder)?;
        Ok(Self(folder))
    }

    fn file(&self) -> io::Result<tempfile::NamedTempFile> {
        tempfile::NamedTempFile::new_in(&self.0)
    }

    fn with(&self, bytes: &[u8]) -> io::Result<TempPath> {
        let mut file = self.file()?;
        file.write_all(bytes)?;
        Ok(file.into_temp_path())
    }
}

/// What a source sends, while it comes.
pub(super) struct Arrival {
    kind: PublishKind,
    parts: Parts,
    counted: Counted,
    /// Which it has until it is checked.
    _place: Place,
}

impl Arrival {
    /// Refuses at once what says that it is too large.
    pub fn begin(sent: Sent, kind: PublishKind, within: Duration, counted: Counted, place: Place) -> Answer<Self> {
        let parts = sent.within(within).parts(most(kind)).map_err(|refusal| too_large(refusal, kind))?;
        Ok(Self { kind, parts, counted, _place: place })
    }

    async fn next(&mut self) -> Answer<Option<Bytes>> {
        let part = self.parts.next().await.map_err(|refusal| too_large(refusal, self.kind))?;
        if let Some(part) = &part {
            self.counted.add(part)?;
        }
        Ok(part)
    }

    /// A tile, whole: its two files, and what it is to hold.
    pub async fn tile(mut self, source: &Source, shelf: &Arc<Shelf>) -> Answer<Parcel> {
        let mut body = Vec::new();
        while let Some(part) = self.next().await? {
            body.extend_from_slice(&part);
        }
        let (name, shelf) = (source.name.clone(), Arc::clone(shelf));
        aside(move || {
            let tile = published_tile(&body, &name).map_err(refused)?;
            drop(body);
            let data = tile.data.map(|data| shelf.with(json::stringify(&data).as_bytes())).transpose()?;
            Ok(Parcel { version: tile.version, file: shelf.with(json!({ "files": tile.files }).to_string().as_bytes())?, data })
        })
        .await
    }

    /// A site: a line that says which files it has, and then their bytes, one after the other. Those go to the disk as they
    /// come.
    pub async fn site(mut self, source: &Source, shelf: &Shelf) -> Answer<Parcel> {
        let mut line = Vec::new();
        let mut part = loop {
            let mut part = self.next().await?.ok_or_else(|| Refusal::invalid("invalid_body", "the body starts with one line of JSON, then the files' bytes"))?;
            let end = part.iter().position(|byte| *byte == b'\n');
            line.extend_from_slice(&part[..end.unwrap_or(part.len())]);
            if line.len() > HEADER_MOST {
                return Err(Refusal::invalid("invalid_body", format!("the first line of the body has at most {HEADER_MOST} bytes")));
            }
            if let Some(end) = end {
                break part.split_off(end + 1);
            }
        };
        let Site { header, bytes, version, .. } = published_site(&line, &source.name).map_err(refused)?;
        let (file, path) = shelf.file()?.into_parts();
        let mut file = File::from_std(file);
        file.write_all(format!("{header}\n").as_bytes()).await?;
        let mut came = 0;
        loop {
            came += part.len() as u64;
            if came > bytes {
                return Err(Refusal::invalid("invalid_body", "more bytes follow the first line than its files' sizes add up to"));
            }
            file.write_all(&part).await?;
            let Some(next) = self.next().await? else { break };
            part = next;
        }
        if came < bytes {
            return Err(Refusal::invalid("incomplete", format!("the body ended after {came} of the files' {bytes} bytes; nothing was published")));
        }
        file.flush().await?;
        Ok(Parcel { version, file: path, data: None })
    }
}

/// Says of what is too large what it is.
fn too_large(refusal: Refusal, kind: PublishKind) -> Refusal {
    if refusal.status() != StatusCode::PAYLOAD_TOO_LARGE {
        return refusal;
    }
    let (code, message) = match kind {
        PublishKind::Tile => ("too_large", "the body of a widget's publish has at most 8 MB"),
        PublishKind::Site => ("site_too_large", "a site has at most 16 MB"),
    };
    Refusal::new(StatusCode::PAYLOAD_TOO_LARGE, code, message)
}

fn refused(Refused { why, code, message }: Refused) -> Refusal {
    match why {
        Why::Form => Refusal::invalid(code, message),
        Why::Size => Refusal::new(StatusCode::PAYLOAD_TOO_LARGE, code, message),
        Why::Tile(problems) => Refusal::new(StatusCode::UNPROCESSABLE_ENTITY, code, message).beside("problems", problems),
    }
}
