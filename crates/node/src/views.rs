//! The boards' files (`crates/views`).

use std::sync::Arc;

use anyhow::anyhow;
use napi::Result;
use napi::bindgen_prelude::AsyncTask;
use napi_derive::napi;
use tilee_views::{File, Head, Recorded, View};

use crate::work::{Work, failed, off_the_loop};

#[napi(object)]
pub struct ViewHead {
    pub commit: Option<String>,
    pub uploaded_at: String,
    pub problems: String,
}

#[napi(object)]
pub struct ViewFile {
    pub path: String,
    pub text: String,
}

#[napi(object)]
pub struct ViewFileSize {
    pub path: String,
    pub bytes: i64,
}

#[napi(object)]
pub struct StoredViewFile {
    pub path: String,
    pub sha256: String,
    pub bytes: i64,
    pub text: Option<String>,
}

#[napi(object)]
pub struct StoredView {
    pub commit: Option<String>,
    pub uploaded_at: Option<String>,
    pub problems: Option<String>,
    pub files: Vec<StoredViewFile>,
    pub unrecorded: Option<String>,
}

#[napi(object)]
pub struct TidiedViews {
    pub leftovers: u32,
    pub shared: u32,
    pub repaired: Vec<String>,
}

#[napi(object)]
pub struct SweptShelf {
    pub kept: u32,
    pub removed: u32,
    pub removed_bytes: i64,
    pub leftovers: u32,
}

#[napi]
pub struct Views(Arc<tilee_views::Views>);

#[napi]
impl Views {
    #[napi(constructor)]
    pub fn new(data_dir: String) -> Self {
        Self(Arc::new(tilee_views::Views::new(data_dir)))
    }

    #[napi]
    pub fn write(&self, account: String, view: String, head: ViewHead, files: Vec<ViewFile>) -> AsyncTask<Work<NewView>> {
        let views = self.0.clone();
        off_the_loop(move || {
            let files: Vec<File> = files.into_iter().map(|ViewFile { path, text }| File { path, text }).collect();
            Ok(NewView(Some(views.write(&account, named(&view)?, &head.into(), &files, None)?)))
        })
    }

    #[napi]
    pub fn read(&self, account: String, view: String) -> AsyncTask<Work<Option<StoredView>>> {
        let views = self.0.clone();
        off_the_loop(move || Ok(views.read(&account, named(&view)?)?.map(StoredView::from)))
    }

    #[napi]
    pub fn record_size(&self, account: String, view: String) -> AsyncTask<Work<i64>> {
        let views = self.0.clone();
        off_the_loop(move || Ok(views.record_size(&account, named(&view)?)?.try_into()?))
    }

    #[napi]
    pub fn copy(&self, sha256: String) -> AsyncTask<Work<Option<String>>> {
        let views = self.0.clone();
        off_the_loop(move || Ok(views.copy(&sha256)))
    }

    #[napi]
    pub fn accounts(&self) -> AsyncTask<Work<Vec<String>>> {
        let views = self.0.clone();
        off_the_loop(move || views.accounts())
    }

    #[napi]
    pub fn cannot_share(&self) -> AsyncTask<Work<Option<String>>> {
        let views = self.0.clone();
        off_the_loop(move || views.cannot_share())
    }

    #[napi]
    pub fn tidy(&self, account: String, share: bool) -> AsyncTask<Work<TidiedViews>> {
        let views = self.0.clone();
        off_the_loop(move || {
            let tilee_views::Tidied { leftovers, shared, repaired } = views.tidy(&account, share)?;
            Ok(TidiedViews { leftovers, shared, repaired })
        })
    }

    #[napi]
    pub fn sweep(&self, shelf: u8) -> AsyncTask<Work<SweptShelf>> {
        let views = self.0.clone();
        off_the_loop(move || {
            let tilee_views::Swept { kept, removed, removed_bytes, leftovers } = views.sweep(shelf)?;
            Ok(SweptShelf { kept, removed, removed_bytes: removed_bytes.try_into()?, leftovers })
        })
    }
}

#[napi]
pub fn view_size(head: ViewHead, files: Vec<ViewFileSize>) -> Result<i64> {
    let size = || {
        let files = files.into_iter().map(|file| Ok((file.path, file.bytes.try_into()?))).collect::<anyhow::Result<Vec<_>>>()?;
        Ok(tilee_views::size_on_disk(&head.into(), &files)?.try_into()?)
    };
    size().map_err(|error: anyhow::Error| failed(error))
}

/// A view that is written and that nobody sees yet; what is let go of without being put in place is removed.
#[napi]
pub struct NewView(Option<tilee_views::NewView>);

#[napi]
impl NewView {
    #[napi]
    pub fn files(&self) -> Vec<StoredViewFile> {
        let files = self.0.as_ref().map_or(&[][..], |view| view.files());
        files.iter().map(|(path, recorded)| stored_file(path.clone(), recorded.clone(), None)).collect()
    }

    /// The swap itself is done when this returns; the promise ends once the replaced view is removed.
    #[napi]
    pub fn put_in_place(&mut self) -> Result<AsyncTask<Work<()>>> {
        let view = self.0.take().ok_or_else(|| failed(anyhow!("this view is in its place already")))?;
        let replaced = view.put_in_place()?;
        Ok(off_the_loop(move || Ok(replaced.remove()?)))
    }

    #[napi]
    pub fn discard(&mut self) -> AsyncTask<Work<()>> {
        let view = self.0.take();
        off_the_loop(move || {
            drop(view);
            Ok(())
        })
    }
}

impl From<ViewHead> for Head {
    fn from(ViewHead { commit, uploaded_at, problems }: ViewHead) -> Self {
        Self { commit, uploaded_at, problems }
    }
}

impl From<tilee_views::Stored> for StoredView {
    fn from(stored: tilee_views::Stored) -> Self {
        Self {
            commit: stored.commit,
            uploaded_at: stored.uploaded_at,
            problems: stored.problems,
            files: stored.files.into_iter().map(|file| stored_file(file.path, file.recorded, file.text)).collect(),
            unrecorded: stored.unrecorded,
        }
    }
}

fn stored_file(path: String, Recorded { sha256, bytes }: Recorded, text: Option<String>) -> StoredViewFile {
    StoredViewFile { path, sha256, bytes: bytes.try_into().unwrap_or(i64::MAX), text }
}

fn named(view: &str) -> anyhow::Result<View> {
    View::named(view).ok_or_else(|| anyhow!("{view:?} is no view"))
}
