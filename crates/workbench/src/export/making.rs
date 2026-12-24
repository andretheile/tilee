//! Making an archive, a part at a time.

use std::sync::Arc;
use std::vec;

use axum::body::Bytes;
use tilee_kit::{Answer, Kit, Refusal, aside};
use tilee_zip::Archive;
use tokio::sync::Semaphore;

use super::File;

/// A part is of files of about so many bytes.
pub(super) const PART: u64 = 8 * 1024 * 1024;

pub(super) struct Making {
    kit: Arc<Kit>,
    makers: Arc<Semaphore>,
    account: Arc<str>,
    /// The folder that all of it is in.
    folder: String,
    files: vec::IntoIter<File>,
    /// What these hold comes after the files.
    tiles: vec::IntoIter<String>,
    /// None after its last part.
    archive: Option<Archive>,
}

impl Making {
    /// Of these files, and of what each tile holds of which there are any.
    pub fn new(kit: &Arc<Kit>, makers: &Arc<Semaphore>, account: Arc<str>, folder: &str, day: &str, files: Vec<File>) -> Answer<Self> {
        let mut tiles: Vec<_> = files.iter().filter_map(|file| Some(file.path.strip_prefix("widgets/")?.split_once('/')?.0.to_owned())).collect();
        tiles.dedup();
        Ok(Self {
            kit: Arc::clone(kit),
            makers: Arc::clone(makers),
            account,
            folder: folder.to_owned(),
            files: files.into_iter(),
            tiles: tiles.into_iter(),
            archive: Some(Archive::new(day).map_err(Refusal::broken)?),
        })
    }

    /// Its next bytes; `None` after the last.
    pub async fn next(&mut self) -> Answer<Option<Bytes>> {
        let Some(mut archive) = self.archive.take() else { return Ok(None) };
        let (mut files, mut bytes) = (Vec::new(), 0);
        while bytes < PART {
            let Some(file) = self.file().await? else { break };
            bytes += file.bytes.len() as u64;
            files.push(file);
        }
        let folder = self.folder.clone();
        let turn = self.makers.acquire().await;
        let made = aside(move || {
            if files.is_empty() {
                return Ok((archive.end().map_err(Refusal::broken)?, None));
            }
            files.iter_mut().for_each(|file| file.path = format!("{folder}/{}", file.path));
            let files: Vec<_> = files.iter().map(|File { path, bytes, executable }| tilee_zip::File { path, bytes, executable: *executable }).collect();
            Ok((archive.part(&files).map_err(Refusal::broken)?, Some(archive)))
        });
        let (part, archive) = made.await?;
        drop(turn);
        self.archive = archive;
        Ok(Some(part.into()))
    }

    async fn file(&mut self) -> Answer<Option<File>> {
        if let Some(file) = self.files.next() {
            return Ok(Some(file));
        }
        // One by one: others ask for something of the account meanwhile.
        for tile in self.tiles.by_ref() {
            let path = format!("data/{tile}.json");
            if let Some(contents) = self.kit.look(&self.account, move |own| Ok(own.contents(&tile)?)).await? {
                return Ok(Some(File { path, bytes: contents.json.into(), executable: false }));
            }
        }
        Ok(None)
    }
}
