//! What is in a repository, at the paths that somebody asks for.
//!
//! A path may have a `*` for one of its names, which stands for every name there, and `**` for its last, which stands for
//! everything below that is no folder. The same path finds the same in a folder ([`in_folder`]) and in the list of a
//! commit's files ([`in_list`]).

use std::collections::BTreeSet;
use std::ffi::OsStr;

use serde::{Deserialize, Serialize};

use crate::folder::{Entry, Folder, Kind};
use crate::refusal::Result;

/// So many folders below a `**` are looked into.
const DEEPEST: usize = 32;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Type {
    File,
    Dir,
    Link,
    Other,
}

impl From<Kind> for Type {
    fn from(kind: Kind) -> Self {
        match kind {
            Kind::File => Self::File,
            Kind::Folder => Self::Dir,
            Kind::Link => Self::Link,
            Kind::Other => Self::Other,
        }
    }
}

/// Something that is there.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Found {
    /// In the repository.
    pub path: String,
    /// A folder is one that was asked for itself, or one below a `**` that was not looked into.
    pub r#type: Type,
    pub executable: bool,
    pub size: u64,
    /// It is another one whenever the content is: when it was written, or git's name for it. An older Linux counts the time
    /// in steps of some milliseconds, and two writes within one of them look like one.
    pub mark: String,
}

impl Found {
    pub fn is_file(&self) -> bool {
        self.r#type == Type::File
    }

    pub fn is_folder(&self) -> bool {
        self.r#type == Type::Dir
    }

    /// Its last name.
    pub fn name(&self) -> &str {
        self.path.rsplit('/').next().unwrap_or(&self.path)
    }

    fn of(path: String, entry: Entry) -> Self {
        let executable = entry.is_file() && entry.mode() & 0o100 != 0;
        Self { path, r#type: entry.kind().into(), executable, size: entry.size(), mark: format!("{:x}.{:x}.{:x}", entry.inode(), entry.written().1, entry.changed()) }
    }
}

/// What is at these paths below a folder, at most so much of each. What cannot be looked into is as if it were not there; no
/// link is followed.
pub fn in_folder(root: &Folder, paths: &[String], most: usize) -> Result<Vec<Found>> {
    let mut found = Vec::new();
    for path in paths {
        let parts: Vec<_> = path.split('/').collect();
        Search { most: found.len() + most, found: &mut found }.of(&root.again()?, "", &parts);
    }
    Ok(found)
}

struct Search<'a> {
    found: &'a mut Vec<Found>,
    most: usize,
}

impl Search<'_> {
    fn of(&mut self, folder: &Folder, above: &str, parts: &[&str]) {
        match parts {
            [] => {}
            ["**"] => self.below(folder, above, DEEPEST),
            ["*", rest @ ..] => {
                for name in folder.names().unwrap_or_default() {
                    self.at(folder, above, &name, rest);
                }
            }
            // A name that leads elsewhere is none.
            ["" | "." | "..", ..] => {}
            [name, rest @ ..] => self.at(folder, above, OsStr::new(name), rest),
        }
    }

    fn at(&mut self, folder: &Folder, above: &str, name: &OsStr, rest: &[&str]) {
        let Some(entry) = folder.look(name).ok().flatten() else { return };
        // A name that is no text is shown with a mark that no file's name of a board may have.
        let path = format!("{above}{}", name.display());
        if rest.is_empty() {
            self.add(Found::of(path, entry));
        } else if let Ok(inside) = folder.enter(name) {
            self.of(&inside, &format!("{path}/"), rest);
        }
    }

    fn below(&mut self, folder: &Folder, above: &str, depth: usize) {
        for name in folder.names().unwrap_or_default() {
            if self.found.len() >= self.most {
                return;
            }
            let Some(entry) = folder.look(&name).ok().flatten() else { continue };
            let path = format!("{above}{}", name.display());
            match folder.enter(&name) {
                Ok(inside) if entry.is_folder() && depth > 1 => self.below(&inside, &format!("{path}/"), depth - 1),
                _ => self.add(Found::of(path, entry)),
            }
        }
    }

    fn add(&mut self, found: Found) {
        if self.found.len() < self.most {
            self.found.push(found);
        }
    }
}

/// What is at these paths in a list of files, which has no folder of its own.
pub fn in_list(list: &[Found], paths: &[String]) -> Vec<Found> {
    let mut found = Vec::new();
    for path in paths {
        let mut folders = BTreeSet::new();
        for file in list {
            match held(path, &file.path) {
                Some(Held::Whole) => found.push(file.clone()),
                Some(Held::Folder(folder)) if folders.insert(folder) => {
                    found.push(Found { path: folder.to_owned(), r#type: Type::Dir, executable: false, size: 0, mark: String::new() });
                }
                _ => {}
            }
        }
    }
    found
}

/// What a path finds of a file's.
enum Held<'a> {
    Whole,
    /// A folder that the file is in.
    Folder(&'a str),
}

fn held<'a>(asked: &str, file: &'a str) -> Option<Held<'a>> {
    let mut at = 0;
    let mut parts = asked.split('/').peekable();
    while let Some(part) = parts.next() {
        let rest = file.get(at..)?;
        if part == "**" {
            return Some(Held::Whole);
        }
        let name = rest.split('/').next()?;
        if part != "*" && part != name {
            return None;
        }
        at += name.len();
        if parts.peek().is_none() {
            return Some(if at == file.len() { Held::Whole } else { Held::Folder(&file[..at]) });
        }
        // There has to be more of the file's path too.
        at += 1;
    }
    None
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::{PermissionsExt as _, symlink};

    use super::*;

    const FILES: [&str; 7] =
        ["board.json", "widgets/a/index.html", "widgets/a/pictures/1.png", "widgets/a/widget.json", "widgets/b/widget.json", "widgets/note.txt", "x/widgets/a/widget.json"];

    fn asked(paths: &[&str]) -> Vec<String> {
        paths.iter().map(|&path| path.to_owned()).collect()
    }

    fn shown(found: &[Found]) -> Vec<String> {
        found.iter().map(|found| if found.r#type == Type::Dir { format!("{}/", found.path) } else { found.path.clone() }).collect()
    }

    #[test]
    fn a_folder_and_a_list_are_asked_in_the_same_words() {
        let dir = tempfile::tempdir().unwrap();
        for file in FILES {
            fs::create_dir_all(dir.path().join(file).parent().unwrap()).unwrap();
            fs::write(dir.path().join(file), file).unwrap();
        }
        let root = Folder::trusted(dir.path()).unwrap();
        let list: Vec<_> =
            FILES.iter().map(|&path| Found { path: path.to_owned(), r#type: Type::File, executable: false, size: path.len() as u64, mark: path.to_owned() }).collect();
        let cases: [(&[&str], &[&str]); 9] = [
            (&["board.json", "theme.json", "widgets/*/widget.json"], &["board.json", "widgets/a/widget.json", "widgets/b/widget.json"]),
            (&["widgets/*"], &["widgets/a/", "widgets/b/", "widgets/note.txt"]),
            (&["widgets/a/*"], &["widgets/a/index.html", "widgets/a/pictures/", "widgets/a/widget.json"]),
            (&["widgets/a/**"], &["widgets/a/index.html", "widgets/a/pictures/1.png", "widgets/a/widget.json"]),
            (&["widgets"], &["widgets/"]),
            (&["*/a/*"], &["widgets/a/index.html", "widgets/a/pictures/", "widgets/a/widget.json"]),
            (&["board.json/x", "board.json/*", "widgets/c/**", "widget"], &[]),
            (&["x/**"], &["x/widgets/a/widget.json"]),
            (&["../x", "widgets/../board.json", ""], &[]),
        ];
        for (paths, wanted) in cases {
            assert_eq!(shown(&in_folder(&root, &asked(paths), 100).unwrap()), wanted, "{paths:?} in a folder");
            assert_eq!(shown(&in_list(&list, &asked(paths))), wanted, "{paths:?} in a list");
        }
        assert_eq!(in_folder(&root, &asked(&["widgets/a/**", "widgets/*"]), 2).unwrap().len(), 4, "so much of each");
    }

    #[test]
    fn what_was_found_says_what_it_is() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("t")).unwrap();
        fs::write(dir.path().join("t/run.sh"), "ls").unwrap();
        fs::set_permissions(dir.path().join("t/run.sh"), fs::Permissions::from_mode(0o755)).unwrap();
        symlink("run.sh", dir.path().join("t/link")).unwrap();
        symlink("t", dir.path().join("u")).unwrap();
        let root = Folder::trusted(dir.path()).unwrap();
        let found = |path: &str| in_folder(&root, &asked(&[path]), 100).unwrap();
        let [link, run] = <[Found; 2]>::try_from(found("t/**")).unwrap();
        assert_eq!((link.r#type, link.executable, run.r#type, run.executable, run.size), (Type::Link, false, Type::File, true, 2));
        assert_eq!((run.name(), run.is_file(), link.is_file()), ("run.sh", true, false));
        assert_eq!(found("u/*"), [], "no link is followed");
        assert_eq!(found("u")[0].r#type, Type::Link);
        assert_eq!(found("t/run.sh")[0].mark, run.mark);
        // Longer than any step in which Linux counts the time of a file.
        std::thread::sleep(std::time::Duration::from_millis(20));
        fs::write(dir.path().join("t/run.sh"), "id").unwrap();
        assert_ne!(found("t/run.sh")[0].mark, run.mark);
    }
}
