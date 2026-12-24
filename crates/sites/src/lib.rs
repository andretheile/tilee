//! The files of the sites that workspaces publish, on the hub's disk.
//!
//! A site is a folder in one of its account's two views, `users/<account>/sites/<view>/<name>/`, with the
//! files as they came in a folder named by the site's version, and what the site is in `index.json`. Two
//! things hold at every moment, also after a crash:
//!
//! - **A site is old or new, never half**: it is written beside the one in use and swapped in whole.
//! - **Where a file lies says what it holds**: once a site was replaced, nothing lies where the files of its
//!   index did, so that no browser keeps the new bytes as the old file.
//!
//! What a site may hold is decided before it comes here. The calls for one view of an account that write
//! come one after another; the caller sees to that.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use aws_lc_rs::digest;
use base64::Engine as _;
use base64::prelude::BASE64_URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use tilee_disk::{NewFolder, Place, account_folder, below, dir_is_real, make_real_dirs, names, regular_file, write_new};

pub use tilee_disk::Replaced;

const INDEX: &str = "index.json";
/// The folder of the files until all are there and give the site its version.
const UNNAMED: &str = "files";
/// How much of a SHA-256 names a file's content in its address and its `ETag`: 132 bits, in base64url.
const TAG_LEN: usize = 22;
/// The same for a state of a whole site: 64 bits, in hex.
const VERSION_BYTES: usize = 8;

/// Which site of whom.
pub struct Site<'a> {
    pub account: &'a str,
    pub view: &'a str,
    pub name: &'a str,
}

/// What is known of a site besides its files.
pub struct Head<'a> {
    pub commit: Option<&'a str>,
    /// The sender's own hash of what it sent.
    pub hash: &'a str,
    /// What `site.json` says, as JSON.
    pub manifest: &'a str,
    pub uploaded_at: &'a str,
}

/// What is kept of a site: `index.json`.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Index {
    pub name: String,
    pub commit: Option<String>,
    pub hash: String,
    /// Names this state of the site: it changes with every path, content and the manifest.
    pub version: String,
    pub manifest: Box<RawValue>,
    pub uploaded_at: String,
    /// Of all files.
    pub bytes: u64,
    /// By their paths.
    pub files: BTreeMap<String, File>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct File {
    pub size: u64,
    /// Names the file's content, for its `ETag`.
    pub tag: String,
}

pub struct Sites {
    data: PathBuf,
}

impl Sites {
    /// The sites below the hub's data folder. Nothing is made there before the first write.
    pub fn new(data: impl Into<PathBuf>) -> Self {
        Self { data: data.into() }
    }

    /// The names of an account's sites in a view. First it cleans up what an interrupted write left.
    pub fn names(&self, account: &str, view: &str) -> Result<Vec<String>> {
        let home = self.home(account, view)?;
        if !dir_is_real(&home) {
            return Ok(Vec::new());
        }
        for place in Place::interrupted(&home)? {
            place.bring_back();
            place.remove_leftovers()?;
        }
        Ok(there(&home)?)
    }

    /// How many sites an account has in a view. It cleans up nothing, so that it can be asked while one is written.
    pub fn count(&self, account: &str, view: &str) -> Result<usize> {
        Ok(there(&self.home(account, view)?)?.len())
    }

    /// What is kept of a site; None when there is no such site, or not the files it speaks of.
    pub fn index(&self, site: &Site) -> Result<Option<Index>> {
        let folder = self.place(site)?.folder();
        let Some((file, _)) = regular_file(&folder, INDEX) else { return Ok(None) };
        let index = tilee_disk::unless_gone(fs::read(file), Vec::new())?;
        let index = serde_json::from_slice(&index).ok().filter(|index: &Index| index.name == site.name);
        Ok(index.filter(|index| below(&folder, &index.version).is_some_and(|files| dir_is_real(&files))))
    }

    /// Where a file of this version of a site lies. Nothing is there when the site has no such file, or has
    /// another version by now.
    pub fn file(&self, site: &Site, version: &str, path: &str) -> Result<PathBuf> {
        let folder = self.place(site)?.folder().join(plain(version)?);
        below(&folder, path).with_context(|| format!("{path:?} is no path of a site's file"))
    }

    /// Writes a site beside the one in use. Nobody sees it before [`NewSite::put_in_place`]; dropped
    /// before that, it is removed.
    pub fn write<'a>(&self, site: &Site, head: &Head, files: impl IntoIterator<Item = (&'a str, &'a [u8])>) -> Result<NewSite> {
        let place = self.place(site)?;
        let home = Home(self.home(site.account, site.view)?);
        make_real_dirs(&self.data, &home.0)?;
        let folder = place.begin()?;
        let unnamed = folder.path().join(UNNAMED);
        fs::create_dir(&unnamed)?;
        let mut written = BTreeMap::new();
        for (path, bytes) in files {
            let target = below(&unnamed, path).with_context(|| format!("{path:?} is no path of a site's file"))?;
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)?;
            }
            write_new(&target, bytes, false).with_context(|| path.to_owned())?;
            written.insert(path.to_owned(), File { size: bytes.len() as u64, tag: tag_of(bytes) });
        }
        let version = version(&written, head.manifest);
        fs::rename(&unnamed, folder.path().join(&version))?;
        let index = Index {
            name: site.name.to_owned(),
            commit: head.commit.map(str::to_owned),
            hash: head.hash.to_owned(),
            version,
            manifest: serde_json::from_str(head.manifest)?,
            uploaded_at: head.uploaded_at.to_owned(),
            bytes: written.values().map(|file| file.size).sum(),
            files: written,
        };
        write_new(&folder.path().join(INDEX), &serde_json::to_vec(&index)?, false)?;
        Ok(NewSite { folder, index, _home: home })
    }

    /// Takes a site away. What is left to remove, when there was one.
    pub fn remove(&self, site: &Site) -> Result<Option<Replaced>> {
        let place = self.place(site)?;
        if !dir_is_real(&place.folder()) {
            return Ok(None);
        }
        Ok(place.clear()?)
    }

    fn home(&self, account: &str, view: &str) -> Result<PathBuf> {
        Ok(account_folder(&self.data, account)?.join("sites").join(plain(view)?))
    }

    fn place(&self, site: &Site) -> Result<Place> {
        Ok(Place::new(self.home(site.account, site.view)?, plain(site.name)?))
    }
}

/// A site that is written whole and that nobody sees yet.
pub struct NewSite {
    folder: NewFolder,
    index: Index,
    /// It goes after the folder.
    _home: Home,
}

/// The folder that has an account's sites in a view. It goes with the last of them, and those around it up to the account's
/// own when nothing else is in them: an upload that was on its way while its account was deleted leaves nothing behind.
struct Home(PathBuf);

impl Drop for Home {
    fn drop(&mut self) {
        // A folder with something in it stays, and so do those around it.
        let _ = self.0.ancestors().take(3).try_for_each(fs::remove_dir);
    }
}

impl NewSite {
    /// What will be kept of it.
    pub fn index(&self) -> &Index {
        &self.index
    }

    /// Puts it in the place of the one in use, with two renames and nothing else.
    pub fn put_in_place(self) -> std::io::Result<Replaced> {
        self.folder.put_in_place()
    }
}

/// The names of the sites in a folder of them.
fn there(home: &Path) -> std::io::Result<Vec<String>> {
    Ok(names(home)?.into_iter().filter(|name| !name.starts_with('.') && dir_is_real(&home.join(name))).collect())
}

/// `name`, when it can stand in a path as the name of one folder that is in use.
fn plain(name: &str) -> Result<&str> {
    if name.is_empty() || name.starts_with('.') || name.contains('/') {
        bail!("{name:?} is no name of a site, a view or a version");
    }
    Ok(name)
}

fn tag_of(bytes: &[u8]) -> String {
    let mut tag = BASE64_URL_SAFE_NO_PAD.encode(digest::digest(&digest::SHA256, bytes));
    tag.truncate(TAG_LEN);
    tag
}

fn version(files: &BTreeMap<String, File>, manifest: &str) -> String {
    let mut hash = digest::Context::new(&digest::SHA256);
    for (path, File { size, tag }) in files {
        hash.update(format!("{path}\0{size}\0{tag}\0").as_bytes());
    }
    hash.update(manifest.as_bytes());
    hash.finish().as_ref()[..VERSION_BYTES].iter().map(|byte| format!("{byte:02x}")).collect()
}
