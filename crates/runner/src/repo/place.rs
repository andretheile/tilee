//! What there is at a place: in the folder, as somebody may be changing it just now, or in a commit. Both are asked in the
//! same words, so whatever is made of a board's files is made of both in the same way.

use std::collections::BTreeMap;

use tilee_workspace::find::{self, Found};
use tilee_workspace::refusal::Result;

use super::Repository;

/// So much is found of each path in the folder: more than anything that is made of it may have.
const MOST: usize = 2500;
/// So many bytes are read at once.
const AT_ONCE: u64 = 32 << 20;

/// Files in lots that are not too much to be read at once.
pub(super) fn in_lots<T>(files: impl IntoIterator<Item = T>, size: impl Fn(&T) -> u64) -> Vec<Vec<T>> {
    let (mut lots, mut bytes) = (Vec::<Vec<T>>::new(), 0);
    for file in files {
        bytes += size(&file);
        match lots.last_mut() {
            Some(lot) if bytes <= AT_ONCE => lot.push(file),
            _ => {
                bytes = size(&file);
                lots.push(vec![file]);
            }
        }
    }
    lots
}

#[derive(Clone, Copy, Debug)]
pub enum Place<'a> {
    Folder,
    Commit(&'a str),
}

impl Repository {
    /// The latest commit.
    pub async fn latest(&self) -> Result<Option<String>> {
        self.git.commit("HEAD").await
    }

    /// The commit that has this name, or whose name begins so.
    pub async fn commit_named(&self, name: &str) -> Result<Option<String>> {
        self.git.commit(name).await
    }

    /// Git's name for a folder as a commit has it: two folders with the same one have the same in them. An empty path is the
    /// whole repository.
    pub async fn folder_in(&self, commit: &str, path: &str) -> Result<Option<String>> {
        let object = self.git.objects(&[format!("{commit}:{path}")]).await?.pop().flatten();
        Ok(object.filter(|object| object.kind == "tree").map(|object| object.name))
    }

    /// What is at these paths, which may have a `*` for a name and `**` at their end ([`tilee_workspace::find`]).
    pub async fn find(&self, place: Place<'_>, paths: &[&str]) -> Result<Vec<Found>> {
        match place {
            Place::Folder => self.files.find(paths, MOST).await,
            Place::Commit(commit) => {
                let paths: Vec<_> = paths.iter().map(|&path| path.to_owned()).collect();
                Ok(find::in_list(&self.git.held(commit).await?, &paths))
            }
        }
    }

    /// The bytes of those that are files, by their paths. One that has gone since it was found, or that has more than `most`
    /// bytes by now, is not among them.
    pub async fn read(&self, place: Place<'_>, found: &[Found], most: u64) -> Result<BTreeMap<String, Vec<u8>>> {
        let mut read = BTreeMap::new();
        for some in in_lots(found.iter().filter(|found| found.is_file() && found.size <= most), |file| file.size) {
            match place {
                Place::Folder => {
                    let paths: Vec<_> = some.iter().map(|file| file.path.as_str()).collect();
                    let contents = self.files.contents(&paths, most).await?;
                    read.extend(some.iter().zip(contents).filter_map(|(file, content)| Some((file.path.clone(), content?))));
                }
                Place::Commit(_) => {
                    let contents = self.git.contents(some.iter().map(|file| file.mark.as_str())).await?;
                    read.extend(some.iter().filter_map(|file| Some((file.path.clone(), contents.get(&file.mark)?.clone()))));
                }
            }
        }
        Ok(read)
    }

    /// The texts of files, each at a path in a commit of its own. `None` for what is none, or has more than `most` bytes.
    pub async fn texts(&self, files: &[(&str, String)], most: u64) -> Result<Vec<Option<String>>> {
        let names: Vec<_> = files.iter().map(|(commit, path)| format!("{commit}:{path}")).collect();
        let objects: Vec<_> = self.git.objects(&names).await?.into_iter().map(|object| object.filter(|object| object.kind == "blob" && object.size <= most)).collect();
        // Most commits leave most files as they were.
        let sizes: BTreeMap<_, _> = objects.iter().flatten().map(|object| (object.name.as_str(), object.size)).collect();
        let mut texts = BTreeMap::new();
        for some in in_lots(sizes, |(_, size)| *size) {
            let contents = self.git.contents(some.into_iter().map(|(name, _)| name)).await?;
            texts.extend(contents.into_iter().map(|(name, content)| (name, String::from_utf8_lossy(&content).into_owned())));
        }
        Ok(objects.iter().map(|object| texts.get(&object.as_ref()?.name).cloned()).collect())
    }

    /// The text of the file at a path; `None` when there is none, or something else.
    pub async fn text(&self, place: Place<'_>, path: &str, most: u64) -> Result<Option<String>> {
        let found = self.find(place, &[path]).await?;
        Ok(self.read(place, &found, most).await?.remove(path).map(|bytes| String::from_utf8_lossy(&bytes).into_owned()))
    }
}
