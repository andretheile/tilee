//! The repository's commits: what is in one, and how one is made.
//!
//! A commit of the runner's is made from git's objects on top of the latest one, with exactly the bytes that it is given:
//! no setting and no file of the repository's changes their line ends or anything else, and nothing that somebody else has
//! changed in the folder goes into it.

use std::collections::{BTreeMap, BTreeSet};

use tilee_workspace::find::{Found, Type};
use tilee_workspace::refusal::{Refusal, Result};

use super::files::Write;
use super::git::Git;

/// What the refusal of a commit says when it would replace a change in the folder that is not committed yet.
pub const CHANGED: &str = "changed";
/// Where a commit is made before anything knows of it. Nothing ever has this name.
const NOWHERE: &str = "refs/tilee/next";

/// What a commit changes of the one before it.
#[derive(Clone, Debug)]
pub enum Edit {
    Write(Write),
    /// Whatever is at this path goes.
    Remove(String),
    /// The folder at this path becomes one that git has already, by its name there. An empty path is the whole repository.
    Folder {
        path: String,
        tree: String,
    },
}

impl Edit {
    pub fn path(&self) -> &str {
        match self {
            Self::Write(Write { path, .. }) | Self::Remove(path) | Self::Folder { path, .. } => path,
        }
    }

    /// As `git fast-import` reads it.
    fn write_to(&self, stream: &mut Vec<u8>) {
        let path = self.path().replace('\\', r"\\").replace('"', "\\\"").replace('\n', r"\n");
        match self {
            Self::Write(write) => {
                let mode = if write.is_executable() { "100755" } else { "100644" };
                stream.extend(format!("M {mode} inline \"{path}\"\ndata {}\n", write.data.len()).into_bytes());
                stream.extend_from_slice(&write.data);
                stream.push(b'\n');
            }
            Self::Remove(_) => stream.extend(format!("D \"{path}\"\n").into_bytes()),
            Self::Folder { tree, .. } => stream.extend(format!("M 040000 {tree} \"{path}\"\n").into_bytes()),
        }
    }
}

/// Something that git has.
pub struct Object {
    /// Git's own name for it.
    pub name: String,
    /// `blob` for a file, `tree` for a folder.
    pub kind: String,
    pub size: u64,
}

impl Git {
    /// The commit that a name stands for; `None` when it stands for none.
    pub async fn commit(&self, name: &str) -> Result<Option<String>> {
        let output = self.run(&["rev-parse", "-q", "--verify", "--end-of-options", &format!("{name}^{{commit}}")], Vec::new()).await?;
        Ok(Some(String::from_utf8_lossy(&output.out).trim().to_owned()).filter(|commit| output.exit == 0 && !commit.is_empty()))
    }

    /// Everything that a commit has but its folders.
    pub async fn held(&self, commit: &str) -> Result<Vec<Found>> {
        let tree = self.says(&["ls-tree", "-r", "-z", "-l", "--full-tree", commit]).await?;
        Ok(tree.split('\0').filter_map(held).collect())
    }

    /// What git has under each of these names, such as `<commit>:<path>`.
    pub async fn objects(&self, names: &[String]) -> Result<Vec<Option<Object>>> {
        if names.is_empty() {
            return Ok(Vec::new());
        }
        let asked = names.iter().flat_map(|name| [name.as_str(), "\n"]).collect::<String>();
        let out = self.given(&["cat-file", "--batch-check"], asked.into()).await?;
        let out = String::from_utf8_lossy(&out);
        // `<object> <kind> <size>`, or `<name> missing`.
        let mut objects: Vec<_> = out.lines().map(Object::read).collect();
        objects.resize_with(names.len(), || None);
        Ok(objects)
    }

    /// The contents of these files, by git's names for them. One whose object is damaged is not among them.
    pub async fn contents<'a>(&self, files: impl IntoIterator<Item = &'a str>) -> Result<BTreeMap<String, Vec<u8>>> {
        let files: BTreeSet<_> = files.into_iter().collect();
        if files.is_empty() {
            return Ok(BTreeMap::new());
        }
        let asked = files.into_iter().flat_map(|file| [file, "\n"]).collect::<String>();
        let out = self.given(&["cat-file", "--batch"], asked.into()).await?;
        let (mut rest, mut contents) = (out.as_slice(), BTreeMap::new());
        // As above, and on the lines after it the content.
        while let Some(end) = rest.iter().position(|&byte| byte == b'\n') {
            let object = Object::read(&String::from_utf8_lossy(&rest[..end]));
            rest = &rest[end + 1..];
            let Some(object) = object else { continue };
            let Some((content, after)) = usize::try_from(object.size).ok().and_then(|size| rest.split_at_checked(size)) else { break };
            if object.kind == "blob" {
                contents.insert(object.name, content.to_owned());
            }
            rest = after.strip_prefix(b"\n").unwrap_or(after);
        }
        Ok(contents)
    }

    /// Of these files, those that the latest commit does not have with exactly these bytes. One that is a program there
    /// stays one.
    pub async fn lacking(&self, files: Vec<Write>) -> Result<Vec<Write>> {
        let Some(latest) = self.commit("HEAD").await? else { return Ok(files) };
        let paths: BTreeSet<_> = files.iter().map(|file| file.path.clone()).collect();
        let held: BTreeMap<_, _> = self.held(&latest).await?.into_iter().filter(|held| paths.contains(&held.path)).map(|held| (held.path.clone(), held)).collect();
        let contents = self.contents(held.values().filter(|held| held.is_file()).map(|held| held.mark.as_str())).await?;
        let lacking = files.into_iter().filter_map(|file| {
            let Some(held) = held.get(&file.path) else { return Some(file) };
            let is_same = held.is_file() && contents.get(&held.mark) == Some(&file.data);
            (!is_same).then(|| if held.executable { file.executable() } else { file })
        });
        Ok(lacking.collect())
    }

    /// Commits everything that is changed in the folder, new files and files that are gone too. Returns whether anything
    /// was.
    pub async fn commit_everything(&self, message: &str) -> Result<bool> {
        self.says(&["add", "--all"]).await?;
        if self.agrees(&["diff", "--cached", "--quiet"]).await? {
            return Ok(false);
        }
        self.says(&["commit", "--quiet", &format!("--message={message}")]).await?;
        Ok(true)
    }

    /// Commits a change that the folder has already. Whatever else is changed there, or was made ready for a commit, stays as
    /// it is. `None` when the latest commit has it too.
    pub async fn commit_as_is(&self, edits: &[Edit], message: &str) -> Result<Option<String>> {
        let latest = self.latest().await?;
        let Some(next) = self.next(&latest, edits, message).await? else { return Ok(None) };
        self.advance(&latest, &next, "commit", message).await?;
        // The folder's index does not know of it yet. An agent's git may hold that just now: then these files show as
        // changed until the next commit of everything, which has them as they are here.
        let paths = edits.iter().flat_map(|edit| [edit.path(), "\0"]).collect::<String>();
        let _ = self.given(&["reset", "--quiet", "--pathspec-from-file=-", "--pathspec-file-nul"], paths.into()).await;
        Ok(Some(next))
    }

    /// Commits changes, each on top of the one before it, and makes them in the folder. Where that would replace a change that
    /// somebody made there and that is not committed yet, nothing is done ([`CHANGED`]). One that changes nothing is left out;
    /// `None` when all are. `what` is the word for them in git's own record of what happened.
    pub async fn commit_and_make(&self, changes: &[(&[Edit], &str)], what: &str) -> Result<Option<String>> {
        let latest = self.latest().await?;
        let mut last = None;
        for &(edits, message) in changes {
            let before = last.as_ref().map_or(&latest, |(commit, _)| commit);
            if let Some(next) = self.next(before, edits, message).await? {
                last = Some((next, message));
            }
        }
        let Some((next, message)) = last else { return Ok(None) };
        // A file that was only looked at would count as changed.
        let _ = self.agrees(&["update-index", "-q", "--refresh"]).await?;
        self.says(&["read-tree", "-m", "-u", &latest, &next]).await.map_err(|refusal| {
            let is_changed = ["not uptodate", "would be overwritten"].iter().any(|word| refusal.message.contains(word));
            if is_changed { Refusal::new(CHANGED, refusal.message) } else { refusal }
        })?;
        self.advance(&latest, &next, what, message).await?;
        Ok(Some(next))
    }

    /// The commit that the next one goes on top of.
    pub async fn latest(&self) -> Result<String> {
        self.commit("HEAD").await?.ok_or_else(|| Refusal::new("git", "the repository has no commit yet"))
    }

    /// Makes a commit that nothing knows of yet; `None` when it would have the same files as the one before.
    async fn next(&self, latest: &str, edits: &[Edit], message: &str) -> Result<Option<String>> {
        // A name, an address, and the time.
        let who = self.says(&["var", "GIT_COMMITTER_IDENT"]).await?;
        let mut stream = format!("commit {NOWHERE}\nmark :1\ncommitter {}\ndata {}\n{message}\nfrom {latest}\n", who.trim(), message.len() + 1).into_bytes();
        for edit in edits {
            edit.write_to(&mut stream);
        }
        // Without this the commit would keep the name that it was made under.
        stream.extend_from_slice(format!("get-mark :1\nreset {NOWHERE}\n\ndone\n").as_bytes());
        let next = self.given(&["fast-import", "--quiet", "--done"], stream).await?;
        let next = String::from_utf8_lossy(&next).trim().to_owned();
        let trees = self.says(&["rev-parse", &format!("{next}^{{tree}}"), &format!("{latest}^{{tree}}")]).await?;
        let is_same = trees.trim().split_once('\n').is_some_and(|(next, latest)| next == latest);
        Ok((!is_same).then_some(next))
    }

    /// The branch goes on to the next commit, unless it is at another one than this by now.
    async fn advance(&self, latest: &str, next: &str, what: &str, message: &str) -> Result<()> {
        self.says(&["update-ref", "-m", &format!("{what}: {message}"), "HEAD", next, latest]).await.map(drop)
    }
}

impl Object {
    fn read(line: &str) -> Option<Self> {
        let [name, kind, size] = <[&str; 3]>::try_from(line.split(' ').collect::<Vec<_>>()).ok()?;
        Some(Self { name: name.to_owned(), kind: kind.to_owned(), size: size.parse().ok()? })
    }
}

/// What a line of `ls-tree` says: `<mode> <type> <object> <size>`, a tab, the path. A repository inside has no size.
fn held(line: &str) -> Option<Found> {
    let (about, path) = line.split_once('\t')?;
    let [mode, _, object, size] = <[&str; 4]>::try_from(about.split_ascii_whitespace().collect::<Vec<_>>()).ok()?;
    let r#type = match mode {
        "100644" | "100755" => Type::File,
        "120000" => Type::Link,
        _ => Type::Other,
    };
    Some(Found { path: path.to_owned(), r#type, executable: mode == "100755", size: size.parse().unwrap_or_default(), mark: object.to_owned() })
}
