//! The archive of a download (`crates/zip`).

use std::sync::{Arc, Mutex, PoisonError};

use anyhow::Context;
use napi::Env;
use napi::bindgen_prelude::{Buffer, Object, Result, Uint8Array};
use napi_derive::napi;
use tilee_zip::File;

use crate::work::{failed, on_a_thread};

/// The archive until its end was made.
#[napi]
pub struct Archive(Arc<Mutex<Option<tilee_zip::Archive>>>);

#[napi(object)]
pub struct ArchiveFile {
    pub path: String,
    pub bytes: Uint8Array,
    pub executable: bool,
}

#[napi]
impl Archive {
    #[napi(constructor)]
    pub fn new(day: String) -> Result<Self> {
        let archive = tilee_zip::Archive::new(&day).map_err(|error| failed(&error.into()))?;
        Ok(Self(Arc::new(Mutex::new(Some(archive)))))
    }

    #[napi]
    pub fn part<'env>(&self, env: &'env Env, files: Vec<ArchiveFile>) -> Result<Object<'env>> {
        let archive = self.0.clone();
        on_a_thread(env, move || {
            let files: Vec<File> = files.iter().map(|file| File { path: &file.path, bytes: &file.bytes, executable: file.executable }).collect();
            let mut archive = archive.lock().unwrap_or_else(PoisonError::into_inner);
            Ok(Buffer::from(archive.as_mut().context("the archive has ended")?.part(&files)?))
        })
    }

    #[napi]
    pub fn end(&self) -> Result<Buffer> {
        let archive = self.0.lock().unwrap_or_else(PoisonError::into_inner).take();
        let end = archive.context("the archive has ended").and_then(|archive| Ok(archive.end()?));
        end.map(Buffer::from).map_err(|error| failed(&error))
    }
}
