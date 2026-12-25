//! What the Antigravity CLI's own file tools wrote, made writable for the group.
//!
//! The CLI makes a file or a folder that only its own user can write, whatever the umask (seen with 1.5.17).
//! Its commands run as `work` or `quiet`, which could then not change such a file in place, nor could another
//! agent, a script or a job. So this runs as the CLI's user, for the path a write named and for everything
//! when a run ends.
//!
//! `work`, who may change the repository at the same moment, is assumed hostile. Only the entry that was
//! looked at is changed, through its descriptor; only regular files with one name and folders, of this user,
//! on the top's file system, with the group of the folder they are in; and nothing in a `.git`.

use std::collections::BTreeMap;
use std::ffi::OsStr;

use rustix::fs::{Mode, fchmod};
use rustix::io::Errno;
use serde::{Deserialize, Serialize};

use crate::folder::{Entry, Folder, Kind, MAX_DEPTH};
use crate::refusal::{Refusal, Result};

/// The repository, and the temporary folders of the two kinds of run.
pub const TOPS: [&str; 3] = ["/workspace", "/tmp/board/builder", "/tmp/board/assistant"];
const MAX_ENTRIES: usize = 2_000_000;
const GIT: &str = ".git";

/// How many were changed, and why how many others were not.
#[derive(Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Shared {
    pub changed: usize,
    pub skipped: BTreeMap<String, usize>,
    #[serde(skip)]
    seen: usize,
}

/// Where an entry was found: what its group and its file system have to be.
#[derive(Clone, Copy)]
struct Within {
    group: u32,
    device: u64,
}

impl Shared {
    fn skip(&mut self, why: &str) {
        *self.skipped.entry(why.to_owned()).or_default() += 1;
    }

    /// Opens `name` and gives the group its right. Answers the folder it is, when one may go on into it.
    fn entry(&mut self, parent: &Folder, name: &OsStr, within: Within) -> Result<Option<(Folder, Within)>> {
        let Some(looked) = parent.look(name)? else {
            self.skip("missing");
            return Ok(None);
        };
        let why = |error| if error == Errno::LOOP { "link" } else { "unopenable" };
        match looked.kind() {
            Kind::Folder => match parent.enter(name) {
                Ok(folder) => {
                    let now = folder.entry()?;
                    self.share(&folder, looked, now, within)?;
                    if !now.is_same_as(&looked) || now.device() != within.device {
                        return Ok(None);
                    }
                    return Ok(Some((folder, Within { group: now.gid(), ..within })));
                }
                Err(error) => self.skip(why(error)),
            },
            Kind::File => match parent.open_file(name) {
                Ok(open) => self.share(&open.file, looked, open.entry, within)?,
                Err(error) => self.skip(why(error)),
            },
            Kind::Link => self.skip("link"),
            Kind::Other => self.skip("other-kind"),
        }
        Ok(None)
    }

    fn share(&mut self, open: impl std::os::fd::AsFd, looked: Entry, now: Entry, within: Within) -> Result<()> {
        let more = if now.is_folder() { 0o2020 } else { 0o020 };
        let why = if !now.is_same_as(&looked) {
            "swapped"
        } else if now.uid() != rustix::process::getuid().as_raw() {
            "not-own"
        } else if now.device() != within.device {
            "other-file-system"
        } else if now.gid() != within.group {
            "other-group"
        } else if now.is_file() && now.has_other_names() {
            // `work` could make such a name here for a file of the CLI's that is elsewhere.
            "hard-link"
        } else if now.mode() & more == more {
            "as-is"
        } else {
            fchmod(open, Mode::from_raw_mode(now.mode() | more))?;
            self.changed += 1;
            return Ok(());
        };
        self.skip(why);
        Ok(())
    }

    fn below(&mut self, folder: &Folder, within: Within, top: &str, depth: usize) -> Result<()> {
        for name in folder.names()? {
            self.seen += 1;
            if self.seen > MAX_ENTRIES {
                return Err(Refusal::new("E2BIG", format!("more than {MAX_ENTRIES} entries")));
            }
            if name == GIT {
                self.skip("git");
            } else if let Some((inner, within)) = self.entry(folder, &name, within)? {
                if depth >= MAX_DEPTH {
                    return Err(Refusal::new("ELOOP", format!("{top} is more than {MAX_DEPTH} folders deep")));
                }
                self.below(&inner, within, top, depth + 1)?;
            }
        }
        Ok(())
    }

    /// One path, and every folder on the way to it.
    fn path(&mut self, path: &str, tops: &[&str]) -> Result<()> {
        let (top, parts) = below_a_top(path, tops)?;
        if parts.contains(&GIT) {
            self.skip("git");
            return Ok(());
        }
        let (mut folder, mut within) = open_top(top)?;
        let last = parts.len() - 1;
        for (at, part) in parts.iter().enumerate() {
            match self.entry(&folder, OsStr::new(part), within)? {
                Some(next) => (folder, within) = next,
                None if at < last => return Ok(()),
                None => {}
            }
        }
        Ok(())
    }
}

fn open_top(top: &str) -> Result<(Folder, Within), Errno> {
    let folder = Folder::open(top)?;
    let entry = folder.entry()?;
    Ok((folder, Within { group: entry.gid(), device: entry.device() }))
}

/// The top a path lies below, and its parts below it.
fn below_a_top<'a>(path: &'a str, tops: &[&'a str]) -> Result<(&'a str, Vec<&'a str>)> {
    let clean = |path: &'a str| {
        let mut parts = Vec::new();
        for part in path.split('/') {
            match part {
                "" | "." => {}
                ".." => drop(parts.pop()),
                part => parts.push(part),
            }
        }
        parts
    };
    if !path.starts_with('/') || path.contains('\0') {
        return Err(Refusal::new("EINVAL", format!("{path:?} is not an absolute path")));
    }
    let parts = clean(path);
    tops.iter()
        .find_map(|top| parts.strip_prefix(clean(top).as_slice()).filter(|rest| !rest.is_empty()).map(|rest| (*top, rest.to_vec())))
        .ok_or_else(|| Refusal::new("EINVAL", format!("{path:?} is not in the repo or a temporary folder of a run")))
}

/// Everything below the tops that are there.
pub fn everything(tops: &[&str]) -> Result<Shared> {
    let mut shared = Shared::default();
    for top in tops {
        match open_top(top) {
            Ok((folder, within)) => shared.below(&folder, within, top, 1)?,
            Err(Errno::NOENT | Errno::NOTDIR) => {}
            Err(error) => return Err(error.into()),
        }
    }
    Ok(shared)
}

pub fn paths(paths: &[&str], tops: &[&str]) -> Result<Shared> {
    let mut shared = Shared::default();
    for path in paths {
        match shared.path(path, tops) {
            Err(refusal) if refusal.is("ENOENT") => shared.skip("missing"),
            done => done?,
        }
    }
    Ok(shared)
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::{PermissionsExt as _, symlink};
    use std::path::Path;

    use super::*;

    fn mode(path: impl AsRef<Path>) -> u32 {
        fs::metadata(path).unwrap().permissions().mode() & 0o7777
    }

    fn give(path: impl AsRef<Path>, mode: u32) {
        fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
    }

    #[test]
    fn the_group_may_write_what_the_tools_made_and_nothing_else_changes() {
        let dir = tempfile::tempdir().unwrap();
        let top = dir.path().join("repo");
        fs::create_dir_all(top.join("widgets/a")).unwrap();
        fs::create_dir_all(top.join(".git")).unwrap();
        for name in ["widgets/a/index.html", ".git/config", "twice"] {
            fs::write(top.join(name), "").unwrap();
            give(top.join(name), 0o644);
        }
        fs::hard_link(top.join("twice"), top.join("again")).unwrap();
        fs::write(dir.path().join("login"), "").unwrap();
        give(dir.path().join("login"), 0o600);
        symlink("../login", top.join("link")).unwrap();
        give(top.join("widgets"), 0o755);
        give(top.join("widgets/a"), 0o755);
        let tops = [top.to_str().unwrap()];
        let shared = everything(&tops).unwrap();
        assert_eq!(shared.changed, 3);
        assert_eq!(shared.skipped, BTreeMap::from([("git".into(), 1), ("hard-link".into(), 2), ("link".into(), 1)]));
        assert_eq!([mode(top.join("widgets")), mode(top.join("widgets/a/index.html")), mode(top.join("twice"))], [0o2775, 0o664, 0o644]);
        assert_eq!([mode(top.join(".git/config")), mode(dir.path().join("login"))], [0o644, 0o600]);
        assert_eq!(everything(&tops).unwrap().changed, 0);
    }

    #[test]
    fn a_named_path_has_to_be_below_a_top() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("a"), "").unwrap();
        give(dir.path().join("a"), 0o600);
        let top = dir.path().to_str().unwrap();
        for path in ["a", "/etc/passwd", top, &format!("{top}/../x")] {
            assert!(paths(&[path], &[top]).unwrap_err().is("EINVAL"), "{path}");
        }
        assert_eq!(paths(&[&format!("{top}/b/../a"), &format!("{top}/none/x")], &[top]).unwrap().skipped["missing"], 1);
        assert_eq!(mode(dir.path().join("a")), 0o620);
    }
}
