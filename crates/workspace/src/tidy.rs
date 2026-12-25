//! What a user of the image has left and nobody needs any more.
//!
//! The runner names folders and what of them may go, and this runs as the user whose it is: it removes nothing of
//! anybody else's, and follows no link. What an agent's CLI writes down of a conversation is found by the name of its
//! session, and nothing of it is read.

use std::cell::Cell;
use std::collections::HashSet;
use std::ffi::{OsStr, OsString};
use std::os::unix::ffi::OsStrExt as _;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use rustix::io::Errno;
use serde::{Deserialize, Serialize};

use crate::exec::{MAX_ENTRIES, empty, is_moved};
use crate::folder::{Entry, Folder, MAX_DEPTH};
use crate::refusal::{Refusal, Result};

/// The names of sessions are random and long. A shorter one could be part of any name.
const SHORTEST: usize = 16;
pub(crate) const MAX_REQUEST: u64 = 4 << 20;
/// So many reasons are told why something is still there.
const EXAMPLES: usize = 5;

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub sweeps: Vec<Sweep>,
}

/// One folder, and what of it goes. That is always a whole entry: a file, or a folder with all that is in it.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Sweep {
    /// Nobody but its user and root may decide what is at this path.
    pub folder: String,
    /// Which entries are looked at, by their paths in the folder. A part may end in `*`, which stands for any end of the
    /// name. A name that begins with a dot has to be asked for by the dot.
    pub paths: Vec<String>,
    /// An entry goes when nothing in it was written in so many seconds. None: none goes for its age.
    #[serde(default)]
    pub unwritten_for: Option<u64>,
    /// One that has any of these in its name stays, however old it is.
    #[serde(default)]
    pub keep: Vec<String>,
    /// One that has any of these in its name goes, however new it is.
    #[serde(default)]
    pub gone: Vec<String>,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Swept {
    /// How many entries are gone.
    pub removed: usize,
    /// How many could not be removed, or not looked at.
    pub left: usize,
    /// Why, for some of them.
    pub why: Vec<String>,
}

impl Swept {
    fn is_left(&mut self, why: String) {
        self.left += 1;
        if self.why.len() < EXAMPLES {
            self.why.push(why);
        }
    }
}

pub fn answer(Request { sweeps }: Request) -> Result<Swept> {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |now| now.as_secs());
    let uid = rustix::process::geteuid().as_raw();
    let mut swept = Swept::default();
    for sweep in &sweeps {
        if !sweep.folder.starts_with('/') || sweep.paths.iter().any(|path| path.split('/').any(|part| matches!(part, "" | "." | ".."))) {
            return Err(Refusal::new("EINVAL", "a sweep needs an absolute folder, and paths that stay in it"));
        }
        let top = Path::new(&sweep.folder);
        let folder = match Folder::open(top) {
            Ok(folder) => folder,
            Err(Errno::NOENT) => continue,
            Err(error) => {
                swept.is_left(format!("{}: {}", top.display(), Refusal::from(error)));
                continue;
            }
        };
        for path in &sweep.paths {
            let parts: Vec<_> = path.split('/').collect();
            Sweeping { sweep, uid, now, swept: &mut swept }.of(&folder, top, &parts);
        }
    }
    Ok(swept)
}

struct Sweeping<'a> {
    sweep: &'a Sweep,
    uid: u32,
    /// In seconds since 1970.
    now: u64,
    swept: &'a mut Swept,
}

impl Sweeping<'_> {
    /// Sweeps what fits these parts of a path in a folder. True when something of it went.
    fn of(&mut self, folder: &Folder, path: &Path, parts: &[&str]) -> bool {
        let [part, rest @ ..] = parts else { return false };
        if rest.is_empty() {
            return self.entries(folder, path, part);
        }
        let names = match folder.names() {
            Ok(names) => names,
            Err(error) => {
                self.swept.is_left(format!("{}: {}", path.display(), Refusal::from(error)));
                return false;
            }
        };
        let mut is_any_gone = false;
        for name in names.iter().filter(|name| fits(part, name)) {
            // What is no folder of its own, or a link, is on nobody's way.
            let Ok(inside) = folder.enter(name) else { continue };
            if self.of(&inside, &path.join(name), rest) {
                is_any_gone = true;
                // Only one that is empty now. A name that is written out is a place that the CLI has made for itself.
                if part.ends_with('*') {
                    let _ = folder.remove_empty(name);
                }
            }
        }
        is_any_gone
    }

    /// Removes those of the entries that fit and may go. True when one went.
    fn entries(&mut self, folder: &Folder, path: &Path, part: &str) -> bool {
        // They are chosen before anything is removed: what could not be removed whole would look new after that.
        let goes = |name: &OsString| fits(part, name) && matches!(folder.look(name), Ok(Some(entry)) if entry.uid() == self.uid && self.goes(folder, name, &entry));
        let chosen: HashSet<_> = folder.names().unwrap_or_default().into_iter().filter(goes).collect();
        if chosen.is_empty() {
            return false;
        }
        let left = empty(folder, path, |name, entry| entry.uid() == self.uid && (is_moved(name) || chosen.contains(name)), &mut { MAX_ENTRIES });
        let removed = chosen.len().saturating_sub(left.len());
        self.swept.removed += removed;
        for why in left {
            self.swept.is_left(why);
        }
        removed > 0
    }

    fn goes(&self, folder: &Folder, name: &OsStr, entry: &Entry) -> bool {
        let Sweep { unwritten_for, keep, gone, .. } = self.sweep;
        let has = |session: &String| name.as_bytes().windows(session.len().max(1)).any(|part| part == session.as_bytes());
        if gone.iter().any(|session| session.len() >= SHORTEST && has(session)) {
            return true;
        }
        match unwritten_for {
            None => false,
            Some(_) if keep.iter().any(has) => false,
            Some(0) => true,
            Some(seconds) => {
                let since = i64::try_from(self.now.saturating_sub(*seconds)).unwrap_or_default();
                !is_written_since(since, folder, name, entry, MAX_DEPTH, &Cell::new(MAX_ENTRIES))
            }
        }
    }
}

/// Whether a name fits a part of a path: itself, or by how it begins where the part ends in `*`.
fn fits(part: &str, name: &OsStr) -> bool {
    match part.strip_suffix('*') {
        None => name == part,
        Some(begins) => name.as_bytes().starts_with(begins.as_bytes()) && (begins.starts_with('.') || !name.as_bytes().starts_with(b".")),
    }
}

/// Whether something was written since then, in seconds since 1970, in an entry or anywhere below it. What cannot be
/// looked at whole may have been.
fn is_written_since(since: i64, folder: &Folder, name: &OsStr, entry: &Entry, depth: usize, left: &Cell<usize>) -> bool {
    if entry.written().0 > since {
        return true;
    }
    if !entry.is_folder() {
        return false;
    }
    let Ok(inside) = folder.enter(name) else { return true };
    let Ok(mut names) = inside.each_name() else { return true };
    names.any(|name| {
        let Some(fewer) = left.get().checked_sub(1).filter(|_| depth > 0) else { return true };
        left.set(fewer);
        let Ok(name) = name else { return true };
        match inside.look(&name) {
            Ok(Some(entry)) => is_written_since(since, &inside, &name, &entry, depth - 1, left),
            Ok(None) => false,
            Err(_) => true,
        }
    })
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::symlink;
    use std::time::Duration;

    use tempfile::TempDir;

    use super::*;

    const DAY: u64 = 24 * 60 * 60;
    const SESSION: &str = "01a2aeb1-55e1-7640-b17a-deba68af77f1";

    /// Files by their paths, each written so many days ago, as are the folders on the way.
    fn home(files: &[(&str, u64)]) -> TempDir {
        let home = tempfile::tempdir().unwrap();
        for (path, _) in files {
            let path = home.path().join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, "x").unwrap();
        }
        for (path, days) in files {
            for path in home.path().join(path).ancestors().take_while(|path| *path != home.path()) {
                written(path, *days);
            }
        }
        home
    }

    fn written(path: &Path, days: u64) {
        fs::File::open(path).unwrap().set_modified(SystemTime::now() - Duration::from_secs(days * DAY)).unwrap();
    }

    fn sweep(home: &TempDir, paths: &[&str], days: Option<u64>) -> Sweep {
        Sweep {
            folder: home.path().to_str().unwrap().to_owned(),
            paths: paths.iter().map(|&path| path.to_owned()).collect(),
            unwritten_for: days.map(|days| days * DAY),
            ..Sweep::default()
        }
    }

    fn swept(sweep: Sweep) -> Swept {
        answer(Request { sweeps: vec![sweep] }).unwrap()
    }

    fn there(home: &TempDir, paths: &[&str]) -> Vec<bool> {
        paths.iter().map(|path| home.path().join(path).symlink_metadata().is_ok()).collect()
    }

    #[test]
    fn what_was_not_written_for_long_goes_and_everything_else_stays() {
        let home = home(&[
            ("records/2026/11/01/old.jsonl", 40),
            ("records/2026/12/24/new.jsonl", 1),
            ("brain/old/deep/a", 40),
            ("brain/mixed/a", 40),
            ("brain/mixed/deep/b", 2),
            ("brain/.hidden/a", 40),
            ("login.json", 400),
        ]);
        // The folder of what goes on being written may be old itself.
        written(&home.path().join("brain/mixed"), 40);
        let done = swept(sweep(&home, &["records/*/*/*/*", "brain/*", "none/*"], Some(30)));
        assert_eq!(done, Swept { removed: 2, ..Swept::default() });
        assert_eq!(
            there(&home, &["records/2026/11", "records/2026/12/24/new.jsonl", "brain/old", "brain/mixed/a", "brain/.hidden/a", "login.json"]),
            [false, true, false, true, true, true]
        );
        assert_eq!(there(&home, &["records", "brain"]), [true, true]);
    }

    #[test]
    fn a_session_that_goes_on_stays_and_one_that_is_gone_goes_at_any_age() {
        let kept = "9f3ce7f6-6db0-4b8a-a7a3-0d1f4f0a2b11";
        let [old, new, other] = [format!("chats/{kept}.db"), format!("chats/{SESSION}.db"), "chats/other.db".to_owned()];
        let home = home(&[(&old, 90), (&new, 0), (&other, 5)]);
        let asked = Sweep { keep: vec![kept.into()], gone: vec![SESSION.into(), "other".into()], ..sweep(&home, &["chats/*"], Some(30)) };
        assert_eq!(swept(asked).removed, 1);
        assert_eq!(there(&home, &[&old, &new, &other]), [true, false, true], "a short name is nobody's session");
        // One whose CLI clears up by itself loses only what is gone.
        assert_eq!(swept(sweep(&home, &["chats/*"], None)).removed, 0);
        assert_eq!(there(&home, &[&old]), [true]);
    }

    #[test]
    fn a_folder_is_emptied_and_no_link_leads_out_of_it() {
        let home = home(&[("tmp/a/b/c", 0), ("tmp/.hidden", 0), ("tmp/of/others", 0), ("elsewhere/file", 90)]);
        symlink("../elsewhere", home.path().join("tmp/way")).unwrap();
        symlink("elsewhere", home.path().join("link")).unwrap();
        assert_eq!(swept(sweep(&home, &["link/*"], Some(30))), Swept::default());
        assert_eq!(swept(sweep(&home, &["tmp/*", "tmp/.*"], Some(0))).removed, 4);
        assert_eq!(fs::read_dir(home.path().join("tmp")).unwrap().count(), 0);
        assert_eq!(there(&home, &["elsewhere/file"]), [true]);
    }

    #[test]
    fn a_path_that_leads_elsewhere_is_refused() {
        let home = home(&[]);
        for path in ["../*", "a//b", "/etc/*", ""] {
            assert!(answer(Request { sweeps: vec![sweep(&home, &[path], Some(0))] }).unwrap_err().is("EINVAL"), "{path}");
        }
        assert!(answer(Request { sweeps: vec![Sweep { folder: "tmp".into(), ..sweep(&home, &["*"], Some(0)) }] }).is_err());
    }
}
