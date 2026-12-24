//! Owners and modes put right in a tree that its users may change at the same moment.
//!
//! What was looked at is held by its descriptor and compared before it is changed or entered, so a folder that
//! somebody swaps for a link, or for another folder, is left alone. A tree of any size or depth ends the walk and
//! not the preparation: what is not done is noted.

use std::ffi::OsStr;
use std::path::Path;

use rustix::io::Errno;

use crate::folder::{Entry, Folder, Kind};
use crate::refusal::Refusal;

const MAX_DEPTH: usize = 256;
const MAX_ENTRIES: usize = 2_000_000;

/// What an entry is to have; None is what it has.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Wanted {
    pub uid: Option<u32>,
    pub gid: Option<u32>,
    pub mode: Option<u32>,
}

/// Gives every entry below a folder what `wanted` says of it by its path from there. No link is followed or gets
/// a mode, and no other file system is entered. Answers how many entries were changed.
pub fn put_right(top: &Folder, at: &Path, notes: &mut Vec<String>, wanted: impl Fn(&Path, &Entry) -> Wanted) -> usize {
    let mut walk = Walk { at, notes, wanted, device: 0, seen: 0, changed: 0 };
    match top.entry() {
        Ok(entry) => {
            walk.device = entry.device();
            walk.below(top, Path::new(""), 1);
        }
        Err(error) => walk.note(Path::new(""), "could not be looked at", error),
    }
    walk.changed
}

struct Walk<'a, F> {
    at: &'a Path,
    notes: &'a mut Vec<String>,
    wanted: F,
    device: u64,
    seen: usize,
    changed: usize,
}

impl<F: Fn(&Path, &Entry) -> Wanted> Walk<'_, F> {
    fn note(&mut self, path: &Path, what: &str, why: impl Into<Refusal>) {
        self.notes.push(format!("{} {what} ({}); left as it is", self.at.join(path).display(), why.into()));
    }

    fn changed_meanwhile(&mut self, path: &Path) {
        self.notes.push(format!("{} is not what was looked at (it changed while this ran); left as it is", self.at.join(path).display()));
    }

    /// False when there is too much.
    fn below(&mut self, folder: &Folder, path: &Path, depth: usize) -> bool {
        let names = match folder.names() {
            Ok(names) => names,
            Err(error) => {
                self.note(path, "could not be listed", error);
                return true;
            }
        };
        for name in names {
            let path = path.join(&name);
            self.seen += 1;
            if self.seen > MAX_ENTRIES {
                self.notes.push(format!("gave up on {}: more than {MAX_ENTRIES} entries (the last one looked at: {})", self.at.display(), self.at.join(path).display()));
                return false;
            }
            let entry = match folder.look(&name) {
                Ok(Some(entry)) => entry,
                Ok(None) => continue,
                Err(error) => {
                    self.note(&path, "could not be looked at", error);
                    continue;
                }
            };
            let wanted = (self.wanted)(&path, &entry).beside(&entry);
            if wanted != Wanted::default() {
                match change(folder, &name, &entry, wanted) {
                    Ok(true) => self.changed += 1,
                    Ok(false) => self.changed_meanwhile(&path),
                    Err(Errno::NOENT) => continue,
                    Err(error) => self.note(&path, "could not be changed", error),
                }
            }
            if entry.is_folder() && !self.enter(folder, &name, &entry, &path, depth) {
                return false;
            }
        }
        true
    }

    fn enter(&mut self, parent: &Folder, name: &OsStr, looked: &Entry, path: &Path, depth: usize) -> bool {
        if depth >= MAX_DEPTH {
            let path = self.at.join(path);
            self.notes.push(format!("too deep: {} is more than {MAX_DEPTH} folders below {}; what is in it is left as it is", path.display(), self.at.display()));
            return true;
        }
        if looked.device() != self.device {
            self.notes.push(format!("{} is on another file system; what is in it is left as it is", self.at.join(path).display()));
            return true;
        }
        match parent.enter(name).and_then(|folder| Ok((folder.entry()?, folder))) {
            Ok((now, folder)) if now.is_same_as(looked) => return self.below(&folder, path, depth + 1),
            Ok(_) | Err(Errno::LOOP | Errno::NOTDIR) => self.changed_meanwhile(path),
            Err(Errno::NOENT) => {}
            Err(error) => self.note(path, "could not be opened", error),
        }
        true
    }
}

impl Wanted {
    /// Only what the entry does not have already. A link has no mode of its own.
    fn beside(self, entry: &Entry) -> Self {
        Self {
            uid: self.uid.filter(|uid| *uid != entry.uid()),
            gid: self.gid.filter(|gid| *gid != entry.gid()),
            mode: self.mode.filter(|mode| *mode != entry.mode() && entry.kind() != Kind::Link),
        }
    }
}

/// Changes an entry through a descriptor that only names it, so that no pipe waits and no device acts. False when
/// it is something else by now.
fn change(folder: &Folder, name: &OsStr, looked: &Entry, wanted: Wanted) -> Result<bool, Errno> {
    let held = folder.hold(name)?;
    if !held.entry()?.is_same_as(looked) {
        return Ok(false);
    }
    held.set_owner(wanted.uid, wanted.gid)?;
    // A new owner takes the marks beside the rights away, so the mode comes after it.
    if let Some(mode) = wanted.mode {
        held.set_mode(mode)?;
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::{MetadataExt as _, PermissionsExt as _, symlink};

    use super::*;

    fn mode(path: &Path) -> u32 {
        fs::symlink_metadata(path).unwrap().mode() & 0o7777
    }

    fn open_to_the_group(_: &Path, entry: &Entry) -> Wanted {
        Wanted { mode: Some(entry.mode() | if entry.is_folder() { 0o2070 } else { 0o060 }), ..Wanted::default() }
    }

    /// `a/f`, `pipe`, `zz/x` and a link, all closed; and a folder outside.
    fn tree() -> (tempfile::TempDir, tempfile::TempDir) {
        let (tree, outside) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        for (folder, file) in [(tree.path().join("a"), "f"), (tree.path().join("zz"), "x"), (outside.path().join("in"), "secret")] {
            fs::create_dir(&folder).unwrap();
            fs::write(folder.join(file), "").unwrap();
            fs::set_permissions(folder.join(file), fs::Permissions::from_mode(0o600)).unwrap();
            fs::set_permissions(folder, fs::Permissions::from_mode(0o700)).unwrap();
        }
        symlink(outside.path(), tree.path().join("link")).unwrap();
        rustix::fs::mknodat(rustix::fs::CWD, tree.path().join("pipe"), rustix::fs::FileType::Fifo, 0o600.into(), 0).unwrap();
        (tree, outside)
    }

    #[test]
    fn every_entry_gets_what_it_is_to_have_and_nothing_outside_does() {
        let (tree, outside) = tree();
        let mut notes = Vec::new();
        let top = Folder::open(tree.path()).unwrap();
        assert_eq!(put_right(&top, tree.path(), &mut notes, open_to_the_group), 5);
        assert_eq!(notes, [""; 0]);
        assert_eq!(["a", "a/f", "pipe", "zz", "zz/x"].map(|name| mode(&tree.path().join(name))), [0o2770, 0o660, 0o660, 0o2770, 0o660]);
        assert_eq!(["in", "in/secret"].map(|name| mode(&outside.path().join(name))), [0o700, 0o600]);
        // Nothing is left to do.
        assert_eq!(put_right(&top, tree.path(), &mut notes, open_to_the_group), 0);
    }

    #[test]
    fn what_is_swapped_after_the_look_at_it_is_neither_changed_nor_entered() {
        for with_a_link in [true, false] {
            let (tree, outside) = tree();
            let mut notes = Vec::new();
            let zz = tree.path().join("zz");
            let swaps = |path: &Path, entry: &Entry| {
                if path == Path::new("zz") {
                    fs::rename(&zz, tree.path().join("old")).unwrap();
                    if with_a_link { symlink(outside.path().join("in"), &zz).unwrap() } else { fs::rename(outside.path().join("in"), &zz).unwrap() }
                }
                open_to_the_group(path, entry)
            };
            put_right(&Folder::open(tree.path()).unwrap(), tree.path(), &mut notes, swaps);
            let left = format!("{} is not what was looked at (it changed while this ran); left as it is", zz.display());
            assert_eq!(notes, [left.clone(), left]);
            let there = if with_a_link { outside.path().join("in") } else { zz.clone() };
            assert_eq!([mode(&there), mode(&there.join("secret"))], [0o700, 0o600]);
            assert_eq!([mode(&tree.path().join("a/f")), mode(&tree.path().join("old"))], [0o660, 0o700]);
        }
    }

    #[test]
    fn a_tree_that_is_too_deep_ends_there_and_the_rest_is_done() {
        let (tree, _outside) = tree();
        let mut deep = Folder::open(tree.path().join("a")).unwrap();
        for _ in 0..300 {
            deep = deep.enter_or_make("d", 0o700).unwrap();
        }
        let mut notes = Vec::new();
        put_right(&Folder::open(tree.path()).unwrap(), tree.path(), &mut notes, open_to_the_group);
        assert!(notes.len() == 1 && notes[0].starts_with("too deep: ") && notes[0].contains("/a/d/d/"), "{notes:?}");
        assert_eq!(mode(&tree.path().join("zz/x")), 0o660);
    }
}
