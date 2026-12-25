//! What is kept as one file in the folder of an account, beside its boards.

use std::fs;
use std::path::PathBuf;

use serde::Serialize;
use serde::de::DeserializeOwned;
use tilee_disk::{NewFile, account_folder, make_real_dirs, regular_file, remove};
use tilee_kit::{Answer, Everyone, Kit, Refusal};

use crate::{aside, fault};

/// One file, for an account that has one.
#[derive(Clone)]
pub(crate) struct File {
    data: PathBuf,
    folder: PathBuf,
    name: &'static str,
}

impl File {
    pub fn of(kit: &Kit, account: &str, name: &'static str) -> Answer<Self> {
        let data = kit.settings.data_dir.clone();
        let folder = account_folder(&data, account).map_err(|_| Refusal::impossible("the id of an account names a folder"))?;
        Ok(Self { data, folder, name })
    }

    /// What it takes on the disk.
    pub fn size(&self) -> u64 {
        regular_file(&self.folder, self.name).map_or(0, |(_, meta)| meta.len())
    }

    /// `None` where there is none, or none that can be read.
    pub async fn read<T: DeserializeOwned + Send + 'static>(&self) -> Answer<Option<T>> {
        let file = self.clone();
        aside(move || {
            let Some((path, _)) = regular_file(&file.folder, file.name) else { return Ok(None) };
            Ok(serde_json::from_slice(&fs::read(path).map_err(Refusal::broken)?).ok())
        })
        .await
    }

    /// Puts another one in its place, when `may` still says so in the step that does it. False when it says that already.
    pub async fn keep(&self, kit: &Kit, what: impl Serialize, may: impl FnOnce(&Everyone<'_>) -> Answer<()> + Send + 'static) -> Answer<bool> {
        let (file, text) = (self.clone(), serde_json::to_vec(&what)?);
        let new = aside(move || {
            let path = file.folder.join(file.name);
            if fs::read(&path).is_ok_and(|before| before == text) {
                return Ok(None);
            }
            make_real_dirs(&file.data, &file.folder).map_err(fault)?;
            Ok(Some(NewFile::beside(&path, &text).map_err(Refusal::broken)?))
        });
        let Some(new) = new.await? else { return Ok(false) };
        let kept = kit.change_all(move |everyone| {
            may(everyone)?;
            new.put_in_place().map_err(Refusal::broken)
        });
        let kept = kept.await;
        if kept.is_err() {
            // Of an account that was deleted meanwhile nothing stays. A folder with something in it does.
            let folder = self.folder.clone();
            aside(move || Ok(_ = fs::remove_dir(folder))).await?;
        }
        kept.map(|()| true)
    }

    pub async fn remove(&self) -> Answer<()> {
        let path = self.folder.join(self.name);
        aside(move || remove(&path).map_err(Refusal::broken)).await
    }
}
