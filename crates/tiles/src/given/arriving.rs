//! What is on its way from the workspaces. It goes to the disk as it comes, and holds room before any of it is read: a
//! workspace may be anybody's, and send slowly or not at all what it says it sends.

use std::collections::HashMap;
use std::io::Write as _;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use axum::http::StatusCode;
use tempfile::{NamedTempFile, TempPath};
use tilee_kit::limits::Wait;
use tilee_kit::{Answer, Kit, Refusal, Sent};

use super::new_id;
use crate::aside;

const FOLDER: &str = "given-arriving";
/// So many files of an account come at once.
const AT_ONCE: usize = 2;
/// How long a file has to come in whole, from when it is first read.
const WHOLE: Duration = Duration::from_secs(60);
/// The longest beginning by which a picture is known.
const BEGINNING: usize = 16;

pub struct Arriving {
    folder: PathBuf,
    /// How many bytes come at once from all accounts, and from one. One file fits in both, however large it is.
    room: u64,
    share: u64,
    whole: Duration,
    held: Arc<Mutex<Held>>,
}

/// How many bytes each file has that is on its way.
type Held = HashMap<Arc<str>, Vec<u64>>;

/// The room that a file has until it is kept or refused.
pub struct Place {
    held: Arc<Mutex<Held>>,
    account: Arc<str>,
    bytes: u64,
}

/// A file that came whole. It is gone when this is dropped, unless it was put in its place.
pub struct Arrived {
    pub file: TempPath,
    pub beginning: Vec<u8>,
}

impl Arriving {
    /// What was on its way when the hub stopped is no more.
    pub fn new(kit: &Kit, room: u64, largest: u64) -> std::io::Result<Self> {
        let folder = kit.settings.data_dir.join(FOLDER);
        tilee_disk::remove(&folder)?;
        std::fs::create_dir(&folder)?;
        Ok(Self { folder, room: room.max(largest), share: (room / 4).max(largest), whole: kit.tuning.wait("given-body", WHOLE), held: Arc::default() })
    }

    /// Holds room for a file of so many `bytes`: 503 `busy` while there is none.
    pub fn place(&self, account: &Arc<str>, bytes: u64) -> Answer<Place> {
        let mut held = lock(&self.held);
        let all: u64 = held.values().flatten().sum();
        let own = held.get(account).map_or(&[][..], Vec::as_slice);
        if own.len() >= AT_ONCE || own.iter().sum::<u64>() + bytes > self.share || all + bytes > self.room {
            return Err(busy("the hub takes in as many given files as it can at once; give it again in a moment"));
        }
        held.entry(Arc::clone(account)).or_default().push(bytes);
        Ok(Place { held: Arc::clone(&self.held), account: Arc::clone(account), bytes })
    }

    /// Takes in a file that says it has so many `bytes`.
    pub async fn receive(&self, sent: Sent, bytes: u64) -> Answer<Arrived> {
        let late = || {
            let seconds = self.whole.as_secs();
            let says = format!("the file did not arrive within {seconds} seconds; nothing was kept, and its declared length counts toward the account's day");
            Refusal::new(StatusCode::REQUEST_TIMEOUT, "too_slow", says)
        };
        let cut = || Refusal::invalid("incomplete", "the body ended before it was whole; nothing was kept, and its declared length counts toward the account's day");
        let folder = self.folder.clone();
        let mut file = aside(move || Ok(tempfile::Builder::new().suffix(".part").tempfile_in(folder)?)).await?;
        let mut parts = sent.within(self.whole).parts(usize::try_from(bytes).unwrap_or(usize::MAX))?;
        let (mut beginning, mut came) = (Vec::with_capacity(BEGINNING), 0);
        loop {
            let part = parts.next().await.map_err(|refusal| match refusal.code() {
                "too_slow" => late(),
                "payload_too_large" => Refusal::invalid("invalid_body", "the body is longer than its Content-Length; nothing was kept"),
                "invalid_body" => cut(),
                _ => refusal,
            })?;
            let Some(part) = part else { break };
            came += part.len() as u64;
            beginning.extend(part.iter().take(BEGINNING - beginning.len()));
            file = aside(move || {
                file.write_all(&part)?;
                Ok::<NamedTempFile, Refusal>(file)
            })
            .await?;
        }
        if came == bytes { Ok(Arrived { file: file.into_temp_path(), beginning }) } else { Err(cut()) }
    }

    /// Where something may be made of a file that came. It is gone when this is dropped, like the file.
    pub fn beside(&self) -> Answer<TempPath> {
        Ok(TempPath::try_from_path(self.folder.join(format!("{}.picture", new_id())))?)
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        let mut held = lock(&self.held);
        let Some(own) = held.get_mut(&self.account) else { return };
        if let Some(at) = own.iter().position(|bytes| *bytes == self.bytes) {
            own.swap_remove(at);
        }
        if own.is_empty() {
            held.remove(&self.account);
        }
    }
}

/// Nothing of the file was kept.
pub fn busy(why: impl Into<std::borrow::Cow<'static, str>>) -> Refusal {
    Refusal::new(StatusCode::SERVICE_UNAVAILABLE, "busy", why).retry_after(Wait(Duration::from_secs(10)))
}

fn lock(held: &Mutex<Held>) -> MutexGuard<'_, Held> {
    held.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_on_their_way_leave_room_for_other_accounts() {
        let arriving = Arriving { folder: PathBuf::new(), room: 100, share: 25, whole: WHOLE, held: Arc::default() };
        let [anna, ben, carl]: [Arc<str>; 3] = ["anna", "ben", "carl"].map(Into::into);
        let first = arriving.place(&anna, 20).unwrap();
        let refused = |account, bytes| arriving.place(account, bytes).err().map(|refusal| refusal.code().to_owned());
        assert_eq!(refused(&anna, 6).as_deref(), Some("busy"));
        let second = arriving.place(&anna, 5).unwrap();
        // Two of an account, however small.
        assert_eq!(refused(&anna, 0).as_deref(), Some("busy"));
        let others: Vec<_> = ["dan", "eve", "fay"].iter().map(|account| arriving.place(&(*account).into(), 25).unwrap()).collect();
        assert_eq!(refused(&ben, 1).as_deref(), Some("busy"));
        drop(first);
        let of_ben = arriving.place(&ben, 20).unwrap();
        assert_eq!(refused(&carl, 1).as_deref(), Some("busy"));
        drop((second, others, of_ben));
        assert!(lock(&arriving.held).is_empty());
    }
}
