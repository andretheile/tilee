//! Notices what changes in the folder, whoever changes it.
//!
//! The kernel tells of changes at once, but not on every file system, and not always. So its word is only a reason to look:
//! what counts is whether a file is another one than at the last look, and there is a look every other second at least.
//! Nothing is read for that.

use std::fs::{self, Metadata};
use std::hash::{DefaultHasher, Hash as _, Hasher as _};
use std::os::fd::OwnedFd;
use std::os::unix::fs::MetadataExt as _;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use rustix::fs::inotify::{self, CreateFlags, WatchFlags};
use rustix::io::retry_on_intr;
use tilee_log::Log;
use tokio::sync::Notify;
use tokio::time::timeout;

const LONGEST: Duration = Duration::from_secs(2);
/// Who changes one file often changes the next one right after it.
const QUIET: Duration = Duration::from_millis(400);
/// A site is many files, which somebody may write one after another. It has changed when it stays the same for so long.
const SETTLED: Duration = Duration::from_secs(1);
/// So many entries are looked at in each part.
const MOST: usize = 20_000;

/// What is another since the last look.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Changed {
    /// The files of the board and its tiles.
    pub files: bool,
    /// Where a branch stands, or which one it is.
    pub commits: bool,
    pub sites: bool,
}

pub struct Watch {
    folder: PathBuf,
    /// What the kernel is asked to tell of; `None` where it tells nothing.
    events: Option<Arc<OwnedFd>>,
    told: Arc<Notify>,
    seen: Look,
    /// The sites when they were last another, and since when they are so.
    unsettled: Option<(u64, Instant)>,
}

/// How everything was at one moment.
#[derive(Default)]
struct Look {
    files: u64,
    commits: u64,
    sites: u64,
    /// The folders that something may appear in.
    folders: Vec<PathBuf>,
}

impl Look {
    fn at(folder: &Path) -> Self {
        let git = folder.join(".git");
        let mut look = Self { folders: vec![folder.to_owned(), git.clone()], ..Self::default() };
        let mut part = |files: &[PathBuf], folders: &[(PathBuf, usize)]| {
            let mut left = MOST;
            let of_files: u64 = files.iter().fold(0, |sum, file| sum.wrapping_add(mark(file, fs::symlink_metadata(file).ok().as_ref())));
            folders.iter().fold(of_files, |sum, (folder, depth)| sum.wrapping_add(below(folder, *depth, &mut left, &mut look.folders)))
        };
        let files = part(&["board.json", "theme.json"].map(|file| folder.join(file)), &[(folder.join("widgets"), 2), (folder.join("looks"), 1), (folder.join("playbooks"), 1)]);
        let commits = part(&["HEAD", "packed-refs", "logs/HEAD"].map(|file| git.join(file)), &[(git.join("refs/heads"), 4)]);
        let sites = part(&[], &[(folder.join("sites"), 12)]);
        Self { files, commits, sites, ..look }
    }
}

/// What is in a folder, so many levels deep. In which order it is found makes no difference.
fn below(folder: &Path, depth: usize, left: &mut usize, folders: &mut Vec<PathBuf>) -> u64 {
    // Never through a link.
    if !fs::symlink_metadata(folder).is_ok_and(|folder| folder.is_dir()) {
        return mark(folder, None);
    }
    folders.push(folder.to_owned());
    let mut sum = 0_u64;
    for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
        if *left == 0 {
            break;
        }
        *left -= 1;
        let (path, there) = (entry.path(), entry.metadata().ok());
        // Of a folder it counts what is in it, and not when that was changed.
        let is_folder = there.as_ref().is_some_and(Metadata::is_dir) && depth > 1;
        sum = sum.wrapping_add(if is_folder { below(&path, depth - 1, left, folders).wrapping_add(mark(&path, None)) } else { mark(&path, there.as_ref()) });
    }
    sum
}

/// It is another one whenever the file is.
fn mark(path: &Path, there: Option<&Metadata>) -> u64 {
    let mut hasher = DefaultHasher::new();
    path.hash(&mut hasher);
    there.map(|there| (there.ino(), there.mode(), there.size(), there.mtime(), there.mtime_nsec(), there.ctime(), there.ctime_nsec())).hash(&mut hasher);
    hasher.finish()
}

impl Watch {
    pub async fn on(folder: PathBuf, log: &Log) -> Self {
        let events = inotify::init(CreateFlags::CLOEXEC).map(Arc::new);
        let events = events.inspect_err(|error| log.warn("watch.unavailable", &[("error", error), ("effect", &"changes are noticed every other second")])).ok();
        let told = Arc::new(Notify::new());
        if let Some(events) = events.clone() {
            let told = Arc::clone(&told);
            std::thread::spawn(move || {
                let mut words = [0; 4096];
                while retry_on_intr(|| rustix::io::read(&events, &mut words)).is_ok() {
                    told.notify_one();
                }
            });
        }
        let mut watch = Self { folder, events, told, seen: Look::default(), unsettled: None };
        watch.seen = watch.look().await;
        watch
    }

    /// Waits until there may be something new, and looks.
    pub async fn changed(&mut self) -> Changed {
        let longest = if self.unsettled.is_some() { SETTLED } else { LONGEST };
        let quiet = async {
            self.told.notified().await;
            while timeout(QUIET, self.told.notified()).await.is_ok() {}
        };
        let _ = timeout(longest, quiet).await;
        let look = self.look().await;
        let sites = self.are_settled(look.sites);
        let changed = Changed { files: look.files != self.seen.files, commits: look.commits != self.seen.commits, sites };
        self.seen = Look { sites: if sites { look.sites } else { self.seen.sites }, ..look };
        changed
    }

    fn are_settled(&mut self, sites: u64) -> bool {
        let is_other = sites != self.seen.sites;
        let since = self.unsettled.filter(|(unsettled, _)| *unsettled == sites).map_or_else(Instant::now, |(_, since)| since);
        let is_settled = is_other && since.elapsed() >= SETTLED;
        self.unsettled = (is_other && !is_settled).then_some((sites, since));
        is_settled
    }

    async fn look(&self) -> Look {
        let folder = self.folder.clone();
        let look = tokio::task::spawn_blocking(move || Look::at(&folder)).await.unwrap_or_default();
        if let Some(events) = &self.events {
            let what = WatchFlags::CREATE | WatchFlags::DELETE | WatchFlags::MODIFY | WatchFlags::MOVE | WatchFlags::ATTRIB | WatchFlags::ONLYDIR | WatchFlags::DONT_FOLLOW;
            for folder in &look.folders {
                // One that is gone, or one too many, is looked at all the same.
                let _ = inotify::add_watch(events, folder, what);
            }
        }
        look
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn each_change_is_noticed_once() {
        let place = tempfile::tempdir().unwrap();
        let write = |path: &str, text: &str| {
            let path = place.path().join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        };
        write(".git/HEAD", "ref: refs/heads/main");
        write("widgets/a/index.html", "");
        let mut watch = Watch::on(place.path().to_owned(), &Log::new(Box::new(drop))).await;
        let nothing = Changed::default();
        assert_eq!(watch.changed().await, nothing);

        let started = Instant::now();
        write("widgets/b/index.html", "new");
        write("notes/x", "nobody's");
        assert_eq!(watch.changed().await, Changed { files: true, ..nothing });
        assert!(started.elapsed() < LONGEST, "the kernel's word came first");
        for (path, text) in [("widgets/b/index.html", "neu"), ("looks/cookbook.json", "{}"), ("looks/cookbook.json", "{ }")] {
            write(path, text);
            assert_eq!(watch.changed().await, Changed { files: true, ..nothing }, "{path}");
        }
        write(".git/refs/heads/main", "a");
        write("widgets/b/data/much.csv", "");
        assert_eq!(watch.changed().await, Changed { files: true, commits: true, sites: false });

        // A site is told of when nobody writes to it any more.
        write("sites/blog/a.html", "a");
        assert_eq!(watch.changed().await, nothing);
        write("sites/blog/b.html", "b");
        assert_eq!(watch.changed().await, nothing);
        assert_eq!(watch.changed().await, Changed { sites: true, ..nothing });
        // Without the kernel it is noticed too.
        watch.events = None;
        fs::remove_dir_all(place.path().join("widgets/b")).unwrap();
        assert_eq!(watch.changed().await, Changed { files: true, ..nothing });
        assert_eq!(watch.changed().await, nothing);
    }

    #[test]
    fn a_link_leads_nowhere() {
        let place = tempfile::tempdir().unwrap();
        for folder in ["repo/widgets", "elsewhere"] {
            fs::create_dir_all(place.path().join(folder)).unwrap();
        }
        std::os::unix::fs::symlink(place.path().join("elsewhere"), place.path().join("repo/widgets/a")).unwrap();
        let look = || Look::at(&place.path().join("repo"));
        let before = look();
        fs::write(place.path().join("elsewhere/x"), "").unwrap();
        assert_eq!((before.files, before.folders), (look().files, ["repo", "repo/.git", "repo/widgets"].map(|folder| place.path().join(folder)).into()));
    }
}
