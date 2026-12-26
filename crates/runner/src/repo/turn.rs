//! Changes that the runner makes in the repository: one after another, each as a commit of its own.

use std::ops::Deref;

use tilee_workspace::refusal::{Refusal, Result};
use tilee_workspace::repo::Read;
use tokio::sync::MutexGuard;

use super::commits::Edit;
use super::files::Write;
use super::{Held, Repository};

/// What the refusal of a file says that is to be changed when it is none, but a link or a folder.
pub const NO_FILE: &str = "no-file";

/// While somebody has it, nobody else in the runner changes the repository. The agents still do.
pub struct Turn<'a> {
    repository: &'a Repository,
    _alone: MutexGuard<'a, ()>,
}

impl Deref for Turn<'_> {
    type Target = Repository;

    fn deref(&self) -> &Repository {
        self.repository
    }
}

impl Repository {
    pub async fn turn(&self) -> Turn<'_> {
        Turn { repository: self, _alone: self.alone.lock().await }
    }
}

impl Turn<'_> {
    /// The commit that the next one goes on top of.
    pub async fn head(&self) -> Result<String> {
        self.git.latest().await
    }

    /// Whether everything at a path in the folder is as the latest commit has it, and nothing more is there.
    pub async fn is_committed(&self, path: &str) -> Result<bool> {
        let changed = self.git.says(&["status", "--porcelain", "--untracked-files=all", "--ignored=no", "--", path]).await?;
        Ok(changed.trim().is_empty())
    }

    /// The text of a file in the folder that is to be changed there; `None` when nothing is there yet. Something else in its
    /// place is refused with [`NO_FILE`].
    pub async fn text_to_change(&self, path: &str) -> Result<Option<String>> {
        match self.files.read_all([path]).await?.remove(0)? {
            Read::Missing => Ok(None),
            Read::File { data, .. } => Ok(Some(String::from_utf8_lossy(&data.0).into_owned())),
            _ => Err(Refusal::new(NO_FILE, format!("{path} is no file"))),
        }
    }

    /// Commits whatever is changed in the folder, so that nothing of it is lost by what comes now.
    pub async fn save(&self, message: &str) -> Result<()> {
        self.git.commit_everything(message).await.map(drop)
    }

    /// Commits a change and makes it in the folder; `None` when everything is so already. It is refused with
    /// [`CHANGED`](super::CHANGED) where it would replace what somebody changed there and did not commit. `what` is the word
    /// for it in git's own record.
    pub async fn commit(&self, edits: &[Edit], what: &str, message: &str) -> Result<Option<String>> {
        self.commit_each(&[(edits, message)], what).await
    }

    /// The same with several changes, each in a commit of its own: either all of them are made, or none.
    pub async fn commit_each(&self, changes: &[(&[Edit], &str)], what: &str) -> Result<Option<String>> {
        let made = self.git.commit_and_make(changes, what).await?;
        self.adopt(changes.iter().flat_map(|(edits, _)| edits.iter().map(Edit::path))).await;
        Ok(made)
    }

    /// Commits one file as it is in the folder, or that it is gone. `None` when the latest commit has it so.
    pub async fn commit_file(&self, path: &str, message: &str) -> Result<Option<String>> {
        self.commit_files(&[path], message).await
    }

    /// The same for several files, in one commit.
    pub async fn commit_files(&self, paths: &[&str], message: &str) -> Result<Option<String>> {
        let (mut there, mut edits) = (Vec::new(), Vec::new());
        for path in paths {
            match (self.files.look(path).await?, self.files.read(path).await?) {
                (_, Some(now)) => there.push(Write::shared(*path, now)),
                (None, None) => edits.push(Edit::Remove((*path).to_owned())),
                // Something else is there.
                (Some(_), None) => {}
            }
        }
        edits.extend(self.git.lacking(there).await?.into_iter().map(Edit::Write));
        if edits.is_empty() { Ok(None) } else { self.git.commit_as_is(&edits, message).await }
    }

    /// Writes a file in the folder, to be committed later.
    pub async fn write(&self, path: &str, text: &str) -> Result<()> {
        self.files.write(&[Write::shared(path, text)]).await?;
        self.adopt([path]).await;
        Ok(())
    }

    /// Removes whatever is at a path in the folder.
    pub async fn remove(&self, path: &str) -> Result<()> {
        self.files.remove(path).await?;
        self.adopt([path]).await;
        Ok(())
    }

    /// Takes the board that the hub held, and returns the commit that has it.
    pub async fn take_over(&self, held: &Held) -> Result<Option<String>> {
        let taken = held.take(&self.files, &self.git, &self.log).await?;
        self.adopt(held.board().keys().map(ToString::to_string).collect::<Vec<_>>().iter().map(String::as_str)).await;
        Ok(taken)
    }
}
