//! The files of the repository, as they are in its folder.
//!
//! An agent may change every one of them at any moment, and put a link in the place of any. So nothing here acts with the
//! runner's own rights: it is all done by the repository's helper (`tilee_workspace::repo`), as the user whose
//! the files are, and never through a link. The notes are the runner's own, and it does the same with them by itself.

use std::collections::BTreeMap;
use std::path::PathBuf;

use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use tilee_workspace::find::{Found, Type};
use tilee_workspace::memory::Memory;
use tilee_workspace::refusal::{About as _, Refusal, Result};
use tilee_workspace::repo::{self, Data, FoundAll, List, Look, Named, Op, Read, Request, Results, Strayed};

use crate::users::{Command, User, Users};

const HELPER: &str = "/opt/board/runner/exec/board-repo";
/// A file that everybody who works in the repository may change, as all in it are.
const SHARED: u32 = 0o664;

/// A copy of it is the same one.
#[derive(Clone)]
pub struct Files(By);

/// Who gets at them.
#[derive(Clone)]
enum By {
    /// The helper, which is started as this user, with the files below this folder.
    User(Users, User, PathBuf),
    /// The runner itself: the notes in the repository are its own.
    Runner(Memory),
}

/// A file as it was read, by its name in its folder.
#[derive(Debug, PartialEq, Eq)]
pub struct Left {
    pub name: String,
    pub data: Vec<u8>,
    /// Whose it is.
    pub uid: u32,
}

/// A file to write, by its path in the repository.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Write {
    pub path: String,
    pub data: Vec<u8>,
    pub mode: u32,
}

impl Write {
    pub fn shared(path: impl Into<String>, data: impl Into<Vec<u8>>) -> Self {
        Self { path: path.into(), data: data.into(), mode: SHARED }
    }

    /// The same as a program.
    #[must_use]
    pub fn executable(self) -> Self {
        Self { mode: self.mode | 0o111, ..self }
    }

    pub fn is_executable(&self) -> bool {
        self.mode & 0o100 != 0
    }
}

impl Files {
    /// Those of the repository.
    pub fn new(users: Users, repository: PathBuf) -> Self {
        Self(By::User(users, User::Work, repository))
    }

    /// Those in the home of a user, which nobody else gets at.
    pub fn in_home(users: Users, user: User, home: PathBuf) -> Self {
        Self(By::User(users, user, home))
    }

    /// The notes, by their paths in the repository.
    pub fn notes(memory: Memory) -> Self {
        Self(By::Runner(memory))
    }

    /// Reads one; `None` when no file is there, but nothing or something else.
    pub async fn read(&self, path: &str) -> Result<Option<Vec<u8>>> {
        Ok(match self.read_all([path]).await?.remove(0)? {
            Read::File { data, .. } => Some(data.0),
            _ => None,
        })
    }

    /// What is at these paths ([`tilee_workspace::find`]), at most so much of each.
    pub async fn find(&self, paths: &[&str], most: usize) -> Result<Vec<Found>> {
        let paths = paths.iter().map(|&path| path.to_owned()).collect();
        self.one(Op::Find { paths, most }).await.map(|FoundAll { found }| found)
    }

    /// The bytes of these files, but for one that is none any more, or has more than `most` of them now.
    pub async fn contents(&self, paths: &[&str], most: u64) -> Result<Vec<Option<Vec<u8>>>> {
        let ops = paths.iter().map(|&path| Op::Read { path: path.to_owned(), max: Some(most) }).collect();
        let read = self.each(ops).await?.into_iter().map(|read| if let Ok(Read::File { data, .. }) = read { Some(data.0) } else { None });
        Ok(read.collect())
    }

    /// Removes whatever is at a path.
    pub async fn remove(&self, path: &str) -> Result<()> {
        self.one::<Value>(Op::Remove { path: path.to_owned(), recursive: true }).await.map(drop)
    }

    /// Makes a folder with exactly these rights, in place of whatever was there.
    pub async fn new_folder(&self, path: &str, mode: u32) -> Result<()> {
        let path = || path.to_owned();
        let ops = vec![Op::Remove { path: path(), recursive: true }, Op::Mkdir { path: path(), mode: Some(mode) }, Op::Chmod { path: path(), mode }];
        self.each::<Value>(ops).await?.into_iter().try_for_each(|done| done.map(drop))
    }

    /// The files right in a folder, but for those that have more than `most` bytes.
    pub async fn left_in(&self, folder: &str, most: u64) -> Result<Vec<Left>> {
        let names: Vec<_> = self.list(folder).await?.into_iter().filter(|entry| entry.r#type == Type::File).map(|entry| entry.name).collect();
        let ops = names.iter().map(|name| Op::Read { path: format!("{folder}/{name}"), max: Some(most) }).collect();
        let read = names.into_iter().zip(self.each(ops).await?);
        Ok(read.filter_map(|(name, read)| if let Ok(Read::File { data, uid, .. }) = read { Some(Left { name, data: data.0, uid }) } else { None }).collect())
    }

    /// Reads several at once, each with what is there or why it cannot be read.
    pub async fn read_all<'a>(&self, paths: impl IntoIterator<Item = &'a str>) -> Result<Vec<Result<Read>>> {
        self.each(paths.into_iter().map(|path| Op::Read { path: path.to_owned(), max: None }).collect()).await
    }

    /// Writes all of them, or says which could not be. The folders on the way are made.
    pub async fn write(&self, writes: &[Write]) -> Result<()> {
        let ops = writes.iter().map(|Write { path, data, mode }| Op::Write { path: path.clone(), data: Data(data.clone()), mode: Some(*mode), dir_mode: None });
        let written = self.each::<Value>(ops.collect()).await?;
        writes.iter().zip(written).try_for_each(|(write, written)| written.map(drop).about(format_args!("{} could not be written", write.path)))
    }

    /// Makes a link, where nothing is.
    pub async fn link(&self, path: &str, target: &str) -> Result<()> {
        self.one::<Value>(Op::Symlink { path: path.to_owned(), target: target.to_owned() }).await.map(drop)
    }

    /// Moves files into a folder of this name in `into`, each by its whole path, or into `folder`, which an earlier call made.
    pub async fn stray(&self, paths: Vec<String>, into: &str, name: &str, folder: Option<String>) -> Result<Strayed> {
        self.one(Op::Stray { paths, into: into.to_owned(), name: name.to_owned(), folder }).await
    }

    /// What is at a path; `None` for nothing.
    pub async fn look(&self, path: &str) -> Result<Option<Look>> {
        let look = self.one(Op::Stat { path: path.to_owned() }).await?;
        Ok(Some(look).filter(|look| matches!(look, Look::There { .. })))
    }

    pub async fn list(&self, folder: &str) -> Result<Vec<Named>> {
        self.one(Op::List { path: folder.to_owned() }).await.map(|List { entries }| entries)
    }

    async fn one<T: DeserializeOwned>(&self, op: Op) -> Result<T> {
        self.each(vec![op]).await?.remove(0)
    }

    /// Does these in one start of the helper, each with what came of it.
    async fn each<T: DeserializeOwned>(&self, ops: Vec<Op>) -> Result<Vec<Result<T>>> {
        if ops.is_empty() {
            return Ok(Vec::new());
        }
        let unreadable = |error: serde_json::Error| Refusal::new("EIO", format!("the repository's helper: {error}"));
        let count = ops.len();
        let ops = ops.iter().map(serde_json::to_value).collect::<Result<_, _>>().map_err(unreadable)?;
        let Results { results } = self.ask(ops).await?;
        if results.len() != count {
            return Err(Refusal::new("EIO", format!("the repository's helper answered {} of {count} times", results.len())));
        }
        Ok(results.into_iter().map(|result| read_result(result).map_err(|refusal| refusal.unwrap_or_else(&unreadable))).collect())
    }

    async fn ask(&self, ops: Vec<Value>) -> Result<Results> {
        let failed = |why: &dyn std::fmt::Display| Refusal::new("EIO", format!("the repository's helper: {why}"));
        let (users, user, root) = match &self.0 {
            By::User(users, user, root) => (users, *user, root),
            By::Runner(memory) => {
                let memory = memory.clone();
                return tokio::task::spawn_blocking(move || memory.answer(ops)).await.map_err(|error| failed(&error))?;
            }
        };
        let root = root.to_str().ok_or_else(|| Refusal::new("EINVAL", "the path of its folder is no text"))?.to_owned();
        let request = serde_json::to_vec(&Request { root, ops }).map_err(|error| failed(&error))?;
        if !users.are_apart() {
            let answered = tokio::task::spawn_blocking(move || repo::answer(&request)).await;
            return answered.map_err(|error| error.to_string()).flatten().map_err(|error| failed(&error));
        }
        let helper = Command {
            program: HELPER.into(),
            args: Vec::new(),
            env: BTreeMap::from([("PATH".into(), "/usr/bin:/bin".into()), ("LANG".into(), "C.UTF-8".into())]),
            folder: "/".into(),
        };
        let said = users.run(user, helper, request).await?;
        serde_json::from_slice(&said.out).map_err(|_| Refusal::new("EIO", format!("the repository's helper failed (exit {}): {}", said.exit, said.errors.trim())))
    }
}

/// What came of one operation: what it gives, or why it was not done.
fn read_result<T: DeserializeOwned>(result: Value) -> Result<T, Result<Refusal, serde_json::Error>> {
    if result.get("ok") == Some(&Value::Bool(true)) { T::deserialize(result).map_err(Err) } else { Err(Refusal::deserialize(result)) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn files_are_written_read_and_removed() {
        let folder = tempfile::tempdir().unwrap();
        let files = Files::new(Users::together(), folder.path().to_owned());
        files.write(&[Write::shared("a/b.txt", "text"), Write::shared("c.bin", [0, 159, 255])]).await.unwrap();
        assert_eq!(files.read("c.bin").await.unwrap(), Some(vec![0, 159, 255]));
        assert_eq!((files.read("a").await.unwrap(), files.read("nothing").await.unwrap()), (None, None));
        std::os::unix::fs::symlink("c.bin", folder.path().join("link")).unwrap();
        let all = files.read_all(["a/b.txt", "../x", "link"]).await.unwrap();
        assert!(matches!(&all[0], Ok(Read::File { data, mode: 0o664, .. }) if data.0 == b"text"));
        assert_eq!(all[1].as_ref().unwrap_err().code, "EINVAL");
        assert!(matches!(&all[2], Ok(Read::Link { .. })));
        assert_eq!(files.write(&[Write::shared("c.bin/x", "")]).await.unwrap_err().to_string(), "c.bin/x could not be written: c.bin/x: Not a directory");
        assert!(files.look("a/b.txt").await.unwrap().is_some() && files.look("b").await.unwrap().is_none());
        let mut names: Vec<_> = files.list(".").await.unwrap().into_iter().map(|entry| entry.name).collect();
        names.sort();
        assert_eq!(names, ["a", "c.bin", "link"]);
    }
}
