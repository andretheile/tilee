//! `board-project`: one step for a project, as the user that its programs run as, for one call of the runner's.
//!
//! A project is somebody else's, so the runner never touches its folder with its own rights. What git fetches and what
//! pip and npm install, every look into it and its end are this program's, as `project1` to `project4`, who reach only
//! what the runner's proxy lets through. While it is at work the runner lets nothing else of the project run.
//!
//! The folder is the one that this program is started in:
//!
//! - `repo/` and `commit`: a repository at the commit that the person agreed to, without a folder of git's ([`git`]).
//! - `packages.lock` and `packages.sha256`: or the packages of PyPI that they agreed to. The second is written last,
//!   when `env/` holds them.
//! - `env/`: the Python environment of either ([`environment`]). Node's modules are in `repo/node_modules`.
//! - `home/` and `tmp/`: for its programs, closed to everybody else.
//! - `stage/` and `env.new/`: what is on the way to `repo/` and `env/`. What a stopped step left goes with the next.

mod environment;
mod git;
mod lock_file;
mod look;
mod package;
mod uv;

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};
use std::time::{Duration, Instant};

use nix::sys::signal::{Signal, killpg};
use nix::unistd::{Pid, User, getuid};
use rustix::process::Resource;
use serde::{Deserialize, Serialize};
use tilee_rules::hash::Sha256;
use tilee_rules::projects::{Commit, Lock, LockFile, PackageName, Packages, Repository};

use crate::exec::{clear_user, remove_own};
use crate::folder::{Folder, Writing};
use crate::follow::{Followed, follow, limit};
use crate::refusal::{About as _, Refusal, Result};
use crate::request::{Failure, answer};
use crate::size::{self, Size};
/// Where the folder of each project is, by the name of its user.
pub use crate::volumes::PROJECTS as FOLDERS;
pub use environment::{Built, Way};
use git::Remote;
pub use git::Source;
pub use lock_file::Requirements;
pub use look::Difference;
pub use package::Installed;

const MIB: u64 = 1024 * 1024;
/// A lock, with room for the rest of a request.
const REQUEST: u64 = Lock::MAX_BYTES as u64 + 64 * 1024;
/// How long whatever has to do with a repository's host may take, and the building of an environment.
const FETCHING: Duration = Duration::from_secs(8 * 60);
const BUILDING: Duration = Duration::from_secs(15 * 60);

/// What the runner asks for.
#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Ask {
    /// What the folder holds: [`Holds`].
    Holds,
    /// What it takes: [`Size`].
    Size,
    /// The project is given up.
    Clear,
    /// What a person is shown of a repository before they agree to it: at a commit or a tag, and with `current` what
    /// changes from that commit to it. It is a whole [`Repository`].
    Look {
        #[serde(flatten)]
        source: Source,
        #[serde(rename = "ref")]
        named: String,
        current: Option<Commit>,
    },
    /// The change from a commit or a tag to another, for whoever builds with the project to read: [`Difference`].
    Diff {
        #[serde(flatten)]
        source: Source,
        from: String,
        to: String,
        #[serde(default)]
        paths: Vec<String>,
    },
    /// Puts the repository at the commit that the person agreed to into `repo/`.
    Fetch {
        #[serde(flatten)]
        source: Source,
        commit: Commit,
    },
    /// The file that says what is installed for the repository, or why none does: [`Locks`].
    LockFile,
    /// Builds the environment that this file asks for: [`Built`].
    Build {
        #[serde(flatten)]
        way: Way,
    },
    /// Builds the environment of the packages that the person agreed to: [`Built`].
    Install {
        #[serde(flatten)]
        packages: Packages,
        #[serde(flatten)]
        way: Way,
    },
    /// Reads the main package's contract again, from the environment of this lock: [`Installed`].
    Contract { package: PackageName, lock: Sha256 },
}

#[derive(Serialize)]
#[serde(untagged)]
enum Answer {
    Holds(Holds),
    Size(Size),
    Done {},
    Look(Box<Repository>),
    Diff(Difference),
    Locks(Locks),
    Built(Box<Built>),
    Contract(Box<Installed>),
}

/// What a project's folder holds.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Holds {
    pub commit: Option<Commit>,
    /// The lock whose packages the environment holds.
    pub lock: Option<Sha256>,
    pub env: Option<Kind>,
}

/// The file that says what is installed for a repository.
#[derive(Debug, Serialize, Deserialize)]
pub struct Locks {
    pub kind: Kind,
    pub file: LockFile,
}

/// What an environment is for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Python,
    Node,
}

impl Kind {
    pub const fn name(self) -> &'static str {
        match self {
            Self::Python => "python",
            Self::Node => "node",
        }
    }
}

pub(crate) fn run() -> ExitCode {
    rustix::process::umask(rustix::fs::Mode::from_raw_mode(0o022));
    answer(REQUEST, |ask: Ask| ask.done(&Slot::mine()?))
}

impl Ask {
    /// How long it may take, which is a little longer than it gives itself.
    pub fn within(&self) -> Duration {
        const MORE: Duration = Duration::from_secs(60);
        match self {
            Self::Look { .. } | Self::Diff { .. } | Self::Fetch { .. } => FETCHING + MORE,
            Self::Build { .. } | Self::Install { .. } => BUILDING + MORE,
            Self::Holds | Self::Size | Self::Clear | Self::LockFile | Self::Contract { .. } => 2 * MORE,
        }
    }

    fn done(self, slot: &Slot) -> Result<Answer, Failure> {
        Ok(match self {
            Self::Holds => Answer::Holds(slot.holds()?),
            Self::Size => Answer::Size(size::of(&slot.path)),
            Self::Clear => {
                slot.clear()?;
                Answer::Done {}
            }
            Self::Look { source, named, current } => Answer::Look(Box::new(look::look(slot, &Remote::open(&source, programs_of_git()?)?, &named, current)?)),
            Self::Diff { source, from, to, paths } => Answer::Diff(look::diff(slot, &Remote::open(&source, programs_of_git()?)?, [&from, &to], &paths)?),
            Self::Fetch { source, commit } => {
                let remote = Remote::open(&source, programs_of_git()?)?;
                let stage = remote.fetch(slot, &commit, 1, None)?;
                look::check_size(&stage)?;
                stage.take_place()?;
                Answer::Done {}
            }
            Self::LockFile => {
                let file = lock_file::find(&slot.repo()?)?;
                Answer::Locks(Locks { kind: lock_file::kind(file), file })
            }
            Self::Build { way } => Answer::Built(Box::new(environment::of_repository(slot, &way, programs_of_a_build()?)?)),
            Self::Install { packages, way } => Answer::Built(Box::new(environment::of_packages(slot, &packages, &way, programs_of_a_build()?)?)),
            Self::Contract { package, lock } => {
                let packages = slot.packages()?.filter(|packages| packages.sha256() == lock).and_then(|lock| Packages::new(package, lock).ok());
                let packages = packages.ok_or_else(|| Refusal::new("not_installed", "the environment of this lock is not whole; it is built again first"))?;
                Answer::Contract(Box::new(Installed::read(&slot.env()?, packages.main())?))
            }
        })
    }
}

/// Git writes what it fetches into one file, which this holds to a size.
fn programs_of_git() -> Result<Programs> {
    const PACK: u64 = 256 * MIB;
    limit([(Resource::Fsize, PACK), (Resource::Cpu, FETCHING.as_secs()), (Resource::As, 3 * 1024 * MIB), (Resource::Nofile, 1024), (Resource::Core, 0)])?;
    Ok(Programs { until: Instant::now() + FETCHING })
}

/// Node sets aside more addresses than there is memory, so none are counted.
fn programs_of_a_build() -> Result<Programs> {
    const FILE: u64 = 512 * MIB;
    limit([(Resource::Fsize, FILE), (Resource::Cpu, BUILDING.as_secs()), (Resource::Nofile, 4096), (Resource::Core, 0)])?;
    Ok(Programs { until: Instant::now() + BUILDING })
}

/// Starts the programs of one step, one after the other, until its time is up.
struct Programs {
    until: Instant,
}

impl Programs {
    /// Runs a program to its end, or to the end of the time with everything that it started, and keeps at most `most`
    /// bytes of what it prints.
    fn run(&self, mut command: Command, most: usize) -> Result<Followed> {
        use std::os::unix::process::CommandExt as _;
        let ((stdout, out), (stderr, err)) = (std::io::pipe()?, std::io::pipe()?);
        let name = command.get_program().to_owned();
        let mut child = command.process_group(0).stdout(out).stderr(err).spawn().about(name.display())?;
        // It holds the program's ends of the pipes, which are to be the program's alone.
        drop(command);
        let group = Pid::from_raw(child.id().cast_signed());
        let followed = follow(&mut child, (stdout, stderr), self.until, most, || {
            let _ = killpg(group, Signal::SIGKILL);
        })?;
        if followed.timed_out { Err(Refusal::new("timeout", "the step took longer than it may")) } else { Ok(followed) }
    }
}

/// A program that gets only what is said here, and finds others where this one does.
fn program(name: impl AsRef<OsStr>, folder: &Path) -> Command {
    let mut command = Command::new(name);
    command.current_dir(folder).env_clear().env("LANG", "C.UTF-8").envs(std::env::var_os("PATH").map(|path| ("PATH", path))).stdin(std::process::Stdio::null());
    command
}

/// The folder of one of a workspace's projects.
struct Slot {
    folder: Folder,
    path: PathBuf,
}

impl Slot {
    /// The folder that this program was started in, if it is started as it has to be.
    fn mine() -> Result<Self> {
        let me = User::from_uid(getuid())?.map(|user| user.name).unwrap_or_default();
        if !me.strip_prefix("project").is_some_and(|slot| slot.parse::<u8>().is_ok()) {
            return Err(Refusal::new("wrong_user", "runs as project1 to project4 only, started by its service"));
        }
        Self::open(std::env::current_dir()?)
    }

    fn open(path: PathBuf) -> Result<Self> {
        let folder = Folder::open(&path)?;
        if folder.entry()?.uid() != getuid().as_raw() {
            return Err(Refusal::new("bad_slot", format!("{} is not a folder of this user", path.display())));
        }
        Ok(Self { folder, path })
    }

    fn holds(&self) -> Result<Holds> {
        let repo = self.folder.enter("repo").ok();
        let commit = repo.as_ref().and_then(|_| Commit::try_from(self.line("commit")?).ok());
        let has = |folder: &Folder, name: &str| folder.look(name).ok().flatten().is_some();
        let env = if self.env().is_ok_and(|env| has(&env, "pyvenv.cfg")) { Some(Kind::Python) } else { repo.filter(|repo| has(repo, "node_modules")).map(|_| Kind::Node) };
        Ok(Holds { commit, lock: self.packages()?.map(|lock| lock.sha256()), env })
    }

    /// The lock of the packages that `env/` holds whole.
    fn packages(&self) -> Result<Option<Lock>> {
        let read = |name| text(&self.folder, name, Lock::MAX_BYTES as u64);
        let lock = read("packages.lock").and_then(|lock| Lock::try_from(lock).ok());
        Ok(lock.filter(|lock| self.line("packages.sha256").as_deref() == Some(&*lock.sha256())))
    }

    /// The one line of a file that says what is here.
    fn line(&self, name: &str) -> Option<String> {
        text(&self.folder, name, 200).map(|line| line.trim().to_owned())
    }

    /// Writes such a line, which is the last thing that a step does.
    fn mark(&self, name: &str, line: &str) -> Result<()> {
        self.folder.write(name, format!("{line}\n").as_bytes(), WRITING)
    }

    fn repo(&self) -> Result<Folder> {
        self.folder.enter("repo").map_err(|_| Refusal::new("missing", "the project is not fetched yet"))
    }

    fn env(&self) -> Result<Folder> {
        Ok(self.folder.enter("env")?)
    }

    /// A folder for its programs, which nobody else may enter.
    fn own(&self, name: &str) -> Result<PathBuf> {
        let folder = self.folder.enter_or_make(name, 0o700)?;
        folder.set_mode(0o700)?;
        Ok(self.path.join(name))
    }

    /// Removes what is there of this name, whatever the project's programs made of it.
    fn remove(&self, name: &str) -> Result<()> {
        remove_own(&self.folder, &self.path, name)
    }

    /// Puts what a step made in the place of what was there.
    fn replace(&self, name: &str, new: &str) -> Result<()> {
        self.folder.exchange(new, name)?;
        self.remove(new)
    }

    /// Leaves nothing of a project, here or where everybody may write, and makes the folder ready for the next.
    fn clear(&self) -> Result<()> {
        // It is closed while it is emptied.
        let mode = self.folder.entry()?.mode();
        clear_user(&self.path, getuid().as_raw())?;
        for name in ["home", "tmp"] {
            self.own(name)?;
        }
        Ok(self.folder.set_mode(mode)?)
    }
}

/// How this program writes a file of its own into the folder.
const WRITING: Writing = Writing { mode: 0o640, synced: false, over_folder: true };

/// The text of a file, or None: there is no such file, it is a link, it holds more than `most` bytes, or it is no text.
fn text(folder: &Folder, name: impl AsRef<OsStr>, most: u64) -> Option<String> {
    let mut file = folder.open_file(name).ok().filter(|file| file.entry.is_file())?;
    String::from_utf8(file.read(most).ok()??).ok()
}
