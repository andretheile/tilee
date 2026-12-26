//! A copy of the retired handles beside the database. One that is restored from a backup has the accounts that were deleted
//! since then again, and does not know that they were; this file does, and they are deleted again. Nothing in it says what
//! a handle was: `<HMAC in hex> <when it was retired>`, a line each.

use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};

use tilee_kit::{Answer, Kit};
use tilee_storage::Retired as Handle;
use tokio::task::spawn_blocking;

use crate::store::deleting;

pub struct Retired(PathBuf);

impl Retired {
    pub fn beside(data: &Path) -> Self {
        Self(data.join("retired-handles"))
    }

    /// Begins the deletion of every account that a backup brought back. It is before all that is asked of the accounts from
    /// now on, whether what this gives is waited for or not.
    pub fn deletes_again(&self, kit: &Kit) -> impl Future<Output = ()> + Send + use<> {
        let (log, more) = (kit.log.clone(), kit.log.clone());
        // A small file, read once before anybody is served.
        let kept = read(&self.0).unwrap_or_else(|error| {
            log.warn("account.retired-file-failed", &[("error", &error)]);
            Vec::new()
        });
        let begin = kit.change_all(move |everyone| {
            everyone.keep_retired(&kept)?;
            for accounts in deleting::delete_again(everyone)? {
                let named: Vec<_> = accounts.iter().map(|account| format!("@{account}")).collect();
                let so = "its handle is retired, so a restored database brought it back; it is deleted again";
                log.info("account.restored", &[("account", &named.join(" ")), ("so", &so)]);
            }
            Ok(())
        });
        async move {
            if let Err(error) = begin.await {
                more.warn("account.restored-failed", &[("error", &error)]);
            }
        }
    }

    /// Has the file and the database know the same handles. When the file cannot be written, that is told and nothing else.
    pub async fn copies(&self, kit: &Kit) {
        if let Err(error) = self.copy(kit).await {
            kit.log.warn("account.retired-file-failed", &[("error", &error)]);
        }
    }

    async fn copy(&self, kit: &Kit) -> Answer<()> {
        let (from, to) = (self.0.clone(), self.0.clone());
        let kept = on_disk(move || read(&from)).await?;
        let (before, all) = kit.change_all(move |everyone| Ok((lines(&kept), everyone.keep_retired(&kept)?))).await?;
        let all = lines(&all);
        if all != before {
            on_disk(move || tilee_disk::replace(&to, all.as_bytes())).await?;
        }
        Ok(())
    }
}

async fn on_disk<T: Send + 'static>(work: impl FnOnce() -> io::Result<T> + Send + 'static) -> io::Result<T> {
    spawn_blocking(work).await.map_err(io::Error::other)?
}

/// A line that is none of these is passed over.
fn read(file: &Path) -> io::Result<Vec<Handle>> {
    let text = match std::fs::read_to_string(file) {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        text => text?,
    };
    let handle = |line: &str| {
        let (hash, at) = line.trim().split_once(' ')?;
        let (retired_at, is_hash) = (at.parse().ok()?, hash.len() == 64 && hash.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')));
        is_hash.then(|| Handle { hash: hash.to_owned(), retired_at })
    };
    Ok(text.lines().filter_map(handle).collect())
}

fn lines(handles: &[Handle]) -> String {
    handles.iter().map(|Handle { hash, retired_at }| format!("{hash} {retired_at}\n")).collect()
}
