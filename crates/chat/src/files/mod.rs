//! Files that people attach to messages. The hub has one only until the workspace fetched it, for a day at the longest, and
//! hands it to nobody else. Nothing of a file goes into the log, and neither does its name.
//!
//! A file lies at `uploads/<account>/<id>` in the data folder, and the account has a record of it. One without a record is
//! still on its way, or was left there, and then the next round removes it.

mod preview;
mod routes;

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::os::unix::fs::DirBuilderExt as _;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use tilee_disk::{below, names, remove};
use tilee_kit::{Account, Answer, Deleted, Kit, Own, Record, Refusal, Time, secrets};
use tilee_rules::passed_files::ATTACHED_MAX_BYTES;
use tilee_rules::triggers::{self, Id};
use tilee_storage::State;
use tilee_workbench::Workbench;
use tokio::fs::{DirBuilder, File, OpenOptions};
use tokio::io::AsyncWriteExt as _;
use tokio::task::spawn_blocking;

use crate::message::Attachment;

pub(crate) use preview::Preview;
pub(crate) use routes::routes;

/// How much may wait for one workspace.
const WAITING: u64 = 200 * 1024 * 1024;
/// How long a file waits for a message, and one of a message for the workspace.
const UNSENT: Duration = Duration::from_secs(60 * 60);
const UNFETCHED: Duration = Duration::from_secs(24 * 60 * 60);

/// A file that waits.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Upload {
    #[serde(flatten)]
    file: Attachment,
    created_at: Time,
    /// The one that it belongs to.
    message: Option<String>,
}

impl Record for Upload {
    const KIND: &'static str = "upload";

    fn id(&self) -> &str {
        &self.file.id
    }

    fn due(&self) -> Option<Time> {
        Some(self.created_at + if self.message.is_some() { UNFETCHED } else { UNSENT })
    }
}

pub(crate) struct Files {
    kit: Arc<Kit>,
    workbench: Arc<Workbench>,
    folder: PathBuf,
    /// How large one may be, and all of an account together.
    most: u64,
    waiting: u64,
    /// Those on their way, by their ids: whose each is, and how large it may get.
    coming: Mutex<HashMap<String, (Arc<str>, u64)>>,
}

impl Files {
    pub fn new(kit: &Arc<Kit>, workbench: &Arc<Workbench>) -> Arc<Self> {
        let files = Arc::new(Self {
            kit: Arc::clone(kit),
            workbench: Arc::clone(workbench),
            folder: kit.settings.data_dir.join("uploads"),
            most: kit.tuning.most("upload-bytes", ATTACHED_MAX_BYTES),
            waiting: kit.tuning.most("uploads-waiting-bytes", WAITING),
            coming: Mutex::default(),
        });
        if !kit.settings.is_local() {
            // What is wrong with the folder, the first file says.
            _ = fs::DirBuilder::new().recursive(true).mode(0o700).create(&files.folder);
        }
        let tidies = Arc::clone(&files);
        kit.work.every("uploads", Duration::from_secs(5 * 60), move || Arc::clone(&tidies).tidy());
        let (work, folder) = (kit.work.clone(), files.folder.clone());
        kit.on(move |Deleted { account }: &Deleted| {
            let its = below(&folder, account);
            work.begin(async move {
                // What stays, the next round finds.
                _ = spawn_blocking(move || its.map(|its| remove(&its))).await;
            });
        });
        files
    }

    /// Why the account can attach none, however its workspace stands right now.
    pub async fn refusal(&self, account: &str) -> Answer<Option<Refusal>> {
        if !self.workbench.is_protected(account).await? {
            let why = "files can be attached once your workspace runs with separate users; it needs an update by your administrator first";
            return Ok(Some(Refusal::conflict("not_protected", why)));
        }
        let usage = self.kit.look(account, Workbench::usage).await?;
        Ok(match usage {
            None => Some(Refusal::conflict("no_file_space", "your workspace has no file space yet, so files cannot be attached; its runner needs an update")),
            Some(usage) if usage.is_over() => {
                let why = "your workspace is over its allowance for files and the database; make room before you attach files";
                Some(Refusal::conflict("over_allowance", why))
            }
            Some(_) => None,
        })
    }

    /// Has room for a file that comes now and has `size` bytes at the most. It is gone again unless it is
    /// [kept](Arrived::keep).
    pub async fn expect(self: &Arc<Self>, account: &Arc<str>, size: u64) -> Answer<Arriving> {
        let (files, whose) = (Arc::clone(self), Arc::clone(account));
        // What becomes a record leaves those that come on this thread too, so none is counted twice or missed.
        let expects = self.kit.look(account, move |own| {
            if files.waiting_of(own)? + size > files.waiting {
                let most = files.waiting >> 20;
                let why = format!("at most {most} MB of files may wait for your workspace at a time; send what is attached first, or remove some");
                return Err(Refusal::conflict("uploads_full", why));
            }
            let id = format!("up_{}", secrets::random::<24>());
            files.coming().insert(id.clone(), (Arc::clone(&whose), size));
            Ok(Arrived { files, account: whose, id, size: 0, is_kept: false })
        });
        let arrived = expects.await?;
        let place = self.place(account, &arrived.id)?;
        DirBuilder::new().recursive(true).mode(0o700).create(place.parent().unwrap_or(&self.folder)).await?;
        let file = OpenOptions::new().write(true).create_new(true).mode(0o600).open(&place).await?;
        Ok(Arriving { file, arrived })
    }

    /// Takes one that is here already.
    pub async fn take(self: &Arc<Self>, account: &Arc<str>, bytes: &[u8]) -> Answer<Arrived> {
        let size = bytes.len() as u64;
        if size > self.most {
            return Err(self.too_large());
        }
        let mut arriving = self.expect(account, size).await?;
        arriving.write(bytes).await?;
        arriving.whole().await
    }

    fn too_large(&self) -> Refusal {
        Refusal::new(StatusCode::PAYLOAD_TOO_LARGE, "too_large", format!("a file may have at most {} MB", self.most >> 20))
    }

    /// How much waits for the account's workspace, with what is on its way.
    fn waiting_of(&self, own: &Account<'_>) -> Answer<u64> {
        let waiting: u64 = own.all::<Upload>()?.iter().map(|upload| upload.file.size).sum();
        Ok(waiting + self.coming().values().filter(|(account, _)| **account == *own.id()).map(|(_, size)| size).sum::<u64>())
    }

    /// The files with these ids, with their previews, for the message that brings them. Each waits for its first one.
    pub fn unsent(&self, own: &Account<'_>, brought: Vec<(String, Option<Preview>)>) -> Answer<Vec<Attachment>> {
        let unsent = |(id, preview): (String, Option<Preview>)| {
            let Some(upload) = self.get(own, &id)?.filter(|upload| upload.message.is_none()) else {
                let why = "a file of this message is not waiting at the hub any more (it may have waited more than an hour); attach it again";
                return Err(Refusal::invalid("unknown_upload", why));
            };
            if preview.is_some() && !upload.file.kind.starts_with("image/") {
                return Err(preview::wrong());
            }
            Ok(Attachment { preview: preview.map(Into::into), ..upload.file })
        };
        brought.into_iter().map(unsent).collect()
    }

    /// They belong to this message, and wait for the workspace now.
    pub(crate) fn go_with(&self, own: &Own<'_>, attached: &[Attachment], message: &str) -> Answer<()> {
        for file in attached {
            if let Some(upload) = own.get::<Upload>(&file.id)? {
                own.put(&Upload { message: Some(message.to_owned()), ..upload })?;
            }
        }
        Ok(())
    }

    /// Those that still wait, as the workspace is told of them.
    pub fn waiting(&self, own: &Account<'_>, attached: &[Attachment]) -> Answer<Vec<triggers::Upload>> {
        let told = |Attachment { id, name, size, kind, .. }| triggers::Upload { id: Id::made(id), name, size, kind: Some(kind) };
        attached.iter().filter_map(|file| self.get(own, &file.id).transpose()).map(|upload| Ok(told(upload?.file))).collect()
    }

    fn get(&self, own: &Account<'_>, id: &str) -> Answer<Option<Upload>> {
        let Some(upload) = own.get::<Upload>(id)? else { return Ok(None) };
        Ok(self.place(own.id(), id)?.exists().then_some(upload))
    }

    /// Removes it, and says whether there was one.
    pub fn delete(&self, own: &Own<'_>, id: &str) -> Answer<bool> {
        let was_there = own.delete::<Upload>(id)?;
        if was_there {
            let place = self.place(own.id(), id)?;
            // What stays, the next round finds.
            own.after(move || _ = remove(&place));
        }
        Ok(was_there)
    }

    /// Where a file of an account lies.
    fn place(&self, account: &str, id: &str) -> Answer<PathBuf> {
        below(&self.folder, account).and_then(|its| below(&its, id)).ok_or_else(|| Refusal::impossible("a file has the name of no file"))
    }

    fn coming(&self) -> MutexGuard<'_, HashMap<String, (Arc<str>, u64)>> {
        self.coming.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Removes those that waited too long, and all in the folder that is no file of an account.
    async fn tidy(self: Arc<Self>) -> Answer<()> {
        let folder = self.folder.clone();
        let lie = move || {
            let files = |account: String| names(&folder.join(&account)).map(|files| (account, files));
            names(&folder)?.into_iter().map(files).collect::<std::io::Result<BTreeMap<_, _>>>()
        };
        let mut lying = spawn_blocking(lie).await.map_err(Refusal::broken)??;
        // Most have a folder with nothing in it.
        lying.retain(|_, files| !files.is_empty());
        for due in self.kit.due_now::<Upload>().await? {
            lying.entry(due.account).or_default();
        }
        for (account, files) in lying {
            if let Err(refusal) = self.tidy_one(&account, files).await {
                self.kit.log.warn("uploads-not-tidied", &[("account", &format_args!("@{account}")), ("error", &refusal)]);
            }
        }
        Ok(())
    }

    /// `lying` are the files in the folder that has the name of an account.
    async fn tidy_one(&self, account: &str, lying: Vec<String>) -> Answer<()> {
        // Asked before the records are: what comes in meanwhile is among these or those.
        let coming: HashSet<String> = self.coming().keys().cloned().collect();
        let (its, whose) = (self.folder.join(account), account.to_owned());
        let left = if self.kit.look_at_all(move |everyone| Ok(everyone.state(&whose)? == State::Unknown)).await? {
            vec![its]
        } else {
            let removes = self.kit.change(account, move |own| {
                let mut stay = coming;
                for upload in own.all::<Upload>()? {
                    if upload.due() <= Some(own.now()) {
                        own.delete::<Upload>(upload.id())?;
                    } else {
                        stay.insert(upload.file.id);
                    }
                }
                Ok(lying.iter().filter(|id| !stay.contains(*id)).map(|id| its.join(id)).collect())
            });
            removes.await?
        };
        spawn_blocking(move || left.iter().try_for_each(|path: &PathBuf| remove(path))).await.map_err(Refusal::broken)??;
        Ok(())
    }
}

/// A file that comes in.
pub(crate) struct Arriving {
    file: File,
    arrived: Arrived,
}

impl Arriving {
    pub async fn write(&mut self, part: &[u8]) -> Answer<()> {
        self.file.write_all(part).await?;
        self.arrived.size += part.len() as u64;
        Ok(())
    }

    /// That was all of it.
    pub async fn whole(self) -> Answer<Arrived> {
        let Self { mut file, arrived } = self;
        file.flush().await?;
        file.sync_all().await?;
        Ok(arrived)
    }
}

/// A file that came in whole.
pub(crate) struct Arrived {
    files: Arc<Files>,
    account: Arc<str>,
    id: String,
    size: u64,
    is_kept: bool,
}

impl Arrived {
    /// Keeps it for a message, as a file of this name and type.
    pub fn keep(self, own: &Own<'_>, name: String, kind: String) -> Answer<Attachment> {
        let file = Attachment { id: self.id.clone(), name, size: self.size, kind, preview: None };
        own.put(&Upload { file: file.clone(), created_at: own.now(), message: None })?;
        own.after(move || self.stays());
        Ok(file)
    }

    fn stays(mut self) {
        self.is_kept = true;
    }
}

impl Drop for Arrived {
    fn drop(&mut self) {
        if !self.is_kept
            && let Ok(place) = self.files.place(&self.account, &self.id)
        {
            // What stays, the next round finds.
            _ = remove(&place);
        }
        self.files.coming().remove(&self.id);
    }
}
