//! The sites that workspaces publish (`crates/sites`).

use std::sync::Arc;

use anyhow::anyhow;
use napi::Result;
use napi::bindgen_prelude::{AsyncTask, Buffer, Uint8Array};
use napi_derive::napi;
use tilee_disk::Replaced;
use tilee_sites::{Head, Site};

use crate::work::{Work, failed, off_the_loop};

#[napi(object)]
pub struct SiteHead {
    pub commit: Option<String>,
    pub hash: String,
    pub manifest: String,
    pub uploaded_at: String,
}

#[napi(object)]
pub struct SiteFile {
    pub path: String,
    pub bytes: Uint8Array,
}

#[napi(object)]
pub struct StoredSiteFile {
    pub bytes: Buffer,
    pub tag: String,
}

#[napi]
pub struct Sites(Arc<tilee_sites::Sites>);

#[napi]
impl Sites {
    #[napi(constructor)]
    pub fn new(data_dir: String) -> Self {
        Self(Arc::new(tilee_sites::Sites::new(data_dir)))
    }

    #[napi]
    pub fn names(&self, account: String, view: String) -> AsyncTask<Work<Vec<String>>> {
        let sites = self.0.clone();
        off_the_loop(move || sites.names(&account, &view))
    }

    #[napi]
    pub fn index(&self, account: String, view: String, name: String) -> AsyncTask<Work<Option<String>>> {
        let sites = self.0.clone();
        off_the_loop(move || sites.index(&Site { account: &account, view: &view, name: &name }))
    }

    #[napi]
    pub fn file(&self, account: String, view: String, name: String, path: String) -> AsyncTask<Work<Option<StoredSiteFile>>> {
        let sites = self.0.clone();
        off_the_loop(move || {
            let file = sites.file(&Site { account: &account, view: &view, name: &name }, &path)?;
            Ok(file.map(|(bytes, tag)| StoredSiteFile { bytes: bytes.into(), tag }))
        })
    }

    #[napi]
    pub fn write(&self, account: String, view: String, name: String, head: SiteHead, files: Vec<SiteFile>) -> AsyncTask<Work<NewSite>> {
        let sites = self.0.clone();
        off_the_loop(move || {
            let head = Head { commit: head.commit.as_deref(), hash: &head.hash, manifest: &head.manifest, uploaded_at: &head.uploaded_at };
            let files = files.iter().map(|file| (file.path.as_str(), &file.bytes[..]));
            Ok(NewSite(Some(sites.write(&Site { account: &account, view: &view, name: &name }, &head, files)?)))
        })
    }

    /// Whether there was one.
    #[napi]
    pub fn remove(&self, account: String, view: String, name: String) -> AsyncTask<Work<bool>> {
        let sites = self.0.clone();
        off_the_loop(move || {
            let removed = sites.remove(&Site { account: &account, view: &view, name: &name })?;
            Ok(removed.map(Replaced::remove).transpose()?.is_some())
        })
    }
}

/// A site that is written and that nobody sees yet; what is let go of without being put in place is removed.
#[napi]
pub struct NewSite(Option<tilee_sites::NewSite>);

#[napi]
impl NewSite {
    #[napi]
    pub fn index(&self) -> Option<String> {
        self.0.as_ref().map(|site| site.index().to_owned())
    }

    /// The swap itself is done when this returns; the promise ends once the replaced site is removed.
    #[napi]
    pub fn put_in_place(&mut self) -> Result<AsyncTask<Work<()>>> {
        let site = self.0.take().ok_or_else(|| failed(&anyhow!("this site is in its place already")))?;
        let replaced = site.put_in_place()?;
        Ok(off_the_loop(move || Ok(replaced.remove()?)))
    }

    #[napi]
    pub fn discard(&mut self) -> AsyncTask<Work<()>> {
        let site = self.0.take();
        off_the_loop(move || {
            drop(site);
            Ok(())
        })
    }
}
