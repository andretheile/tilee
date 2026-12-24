//! The files of a tile on their way from the workspace to the connector that runs its script. Until the person's yes they
//! wait on the disk, each lot under its digest: `users/<account>/tile-runs/<digest>.json`.

use std::collections::HashSet;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use axum::http::StatusCode;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde::{Deserialize, Deserializer, Serialize, Serializer, de};
use tilee_disk::{account_folder, folder_size, names, remove_if_older, replace};
use tilee_kit::{Answer, Refusal};
use tilee_rules::names::TileName;
use tilee_rules::tile_files::{self, CONNECTOR_MAX_BYTES, Fault};

/// The most that a request with them has: they are in base64, in JSON.
pub(super) const BODY_MAX: usize = CONNECTOR_MAX_BYTES as usize * 4 / 3 + 512 * 1024;
/// A file that nobody names is left alone while it is this young: whoever wrote it is just about to name it.
const YOUNG: Duration = Duration::from_secs(60);

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub(super) struct File {
    /// Inside the tile's folder.
    pub path: String,
    pub exec: bool,
    #[serde(rename = "content", serialize_with = "to_base64", deserialize_with = "from_base64")]
    pub bytes: Vec<u8>,
}

fn to_base64<S: Serializer>(bytes: &[u8], to: S) -> Result<S::Ok, S::Error> {
    to.serialize_str(&STANDARD.encode(bytes))
}

fn from_base64<'de, D: Deserializer<'de>>(from: D) -> Result<Vec<u8>, D::Error> {
    let text = String::deserialize(from)?;
    STANDARD.decode(text).map_err(|_| de::Error::custom("content must be base64"))
}

impl File {
    /// As a person can read it, unless it is no text.
    pub fn text(&self) -> Option<&str> {
        std::str::from_utf8(&self.bytes).ok().filter(|text| !text.contains('\0'))
    }
}

/// What the workspace sends of a tile at its latest commit.
#[derive(Debug, Deserialize)]
pub(super) struct Upload {
    commit: Option<String>,
    files: Vec<File>,
}

/// A tile's files, checked whole.
#[derive(Debug)]
pub(super) struct Lot {
    pub commit: Option<String>,
    pub digest: String,
    /// All of them together.
    pub bytes: u32,
    files: Vec<File>,
}

impl Lot {
    pub fn of(tile: &TileName, Upload { commit, files }: Upload) -> Answer<Self> {
        let invalid = |message: String| Refusal::invalid("invalid_body", message);
        let too_large = |message| Refusal::new(StatusCode::PAYLOAD_TOO_LARGE, "too_large", message);
        let is_commit = |commit: &String| (4..=64).contains(&commit.len()) && commit.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'));
        if !commit.iter().all(is_commit) {
            return Err(invalid("commit must be a commit sha".to_owned()));
        }
        let mut taken = tile_files::Files::for_connector(tile);
        for (at, File { path, bytes, .. }) in files.iter().enumerate() {
            taken.add(path, bytes.len() as u64).map_err(|fault| match fault {
                Fault::Name(why) => invalid(format!("files[{at}].path: {why}")),
                Fault::SameName => invalid(format!("files[{at}].path: {path} is there twice")),
                Fault::TooMany => too_large("a tile's files for a connector are at most 500"),
                Fault::TooLarge | Fault::TooMuch => too_large("a tile's files for a connector have at most 5 MB"),
            })?;
        }
        if !files.iter().any(|file| file.path == "widget.json") {
            return Err(invalid("the files hold the tile's widget.json".to_owned()));
        }
        let all: Vec<_> = files.iter().map(|File { path, exec, bytes }| tile_files::File { path, executable: *exec, bytes }).collect();
        Ok(Self { commit, digest: tile_files::digest(&all), bytes: files.iter().map(|file| file.bytes.len() as u32).sum(), files })
    }

    /// What it takes on the disk, at most.
    pub fn stored(&self) -> u64 {
        u64::from(self.bytes) * 4 / 3 + 64 * self.files.len() as u64 + 64
    }
}

/// Where the files of an account's tiles wait. What is done here takes its time, so no thread of the async runtime does it.
pub(super) struct Folder(PathBuf);

#[derive(Deserialize, Serialize)]
struct Kept<F> {
    files: F,
}

impl Folder {
    pub fn of(data: &Path, account: &str) -> io::Result<Self> {
        Ok(Self(account_folder(data, account).map_err(io::Error::other)?.join("tile-runs")))
    }

    fn file(&self, digest: &str) -> PathBuf {
        self.0.join(format!("{digest}.json"))
    }

    /// Keeps them, also when they are there: so they are young again.
    pub fn keep(&self, lot: &Lot) -> io::Result<()> {
        std::fs::create_dir_all(&self.0)?;
        replace(&self.file(&lot.digest), &serde_json::to_vec(&Kept { files: &lot.files })?)
    }

    /// The files of a digest that a tile or a yes names, by their paths; `None` when they are gone.
    pub fn read(&self, digest: &str) -> Option<Vec<File>> {
        let Kept { mut files } = serde_json::from_slice::<Kept<Vec<File>>>(&std::fs::read(self.file(digest)).ok()?).ok()?;
        files.sort_by(|a, b| a.path.cmp(&b.path));
        Some(files)
    }

    pub fn size(&self) -> io::Result<u64> {
        folder_size(&self.0)
    }

    /// Removes the files that nothing names any more.
    pub fn sweep(&self, named: &HashSet<String>) -> io::Result<()> {
        let old = SystemTime::now() - YOUNG;
        for name in names(&self.0)? {
            if !name.strip_suffix(".json").is_some_and(|digest| named.contains(digest)) {
                remove_if_older(&self.0.join(name), old)?;
            }
        }
        Ok(())
    }
}
