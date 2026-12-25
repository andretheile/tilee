//! The server's process.

use std::collections::VecDeque;
use std::io::{BufRead as _, BufReader};
use std::os::unix::process::CommandExt as _;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use nix::sys::signal::{Signal, kill};
use nix::unistd::Pid;

use super::client::Session;
use super::volume::{CLUSTER, PROGRAMS};
use super::{IMAGES, SOCKETS};
use crate::folder::Folder;
use crate::refusal::{About as _, Refusal, Result};

/// The server's socket has a fixed name in whichever folder it is.
pub const SOCKET: &str = ".s.PGSQL.5432";
/// The first start after a crash may have much to read again.
const READY: Duration = Duration::from_secs(300);
/// The last lines of its log that are kept to say why it did not start.
const KEPT: usize = 40;

/// Who can connect.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Reach {
    /// Its own user alone: while it is set up, and while it is found out whether it holds anything.
    Itself,
    /// Those of the workspace who may (`pg_hba.conf`).
    Workspace,
}

impl Reach {
    /// Where the server's socket is then.
    pub fn folder(self) -> PathBuf {
        match self {
            Self::Itself => Path::new(SOCKETS).join(".alone"),
            Self::Workspace => SOCKETS.into(),
        }
    }

    pub fn session(self, database: &str, patience: Duration) -> Result<Session> {
        Session::open(&self.folder().join(SOCKET), database, patience)
    }
}

type Lines = Arc<Mutex<VecDeque<String>>>;

#[derive(Default)]
pub struct Server {
    /// Whoever stops it holds this until it has ended.
    process: Mutex<Option<Child>>,
    lines: Lines,
}

fn lock<T>(what: &Mutex<T>) -> MutexGuard<'_, T> {
    what.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Server {
    /// Starts it, and returns once it answers. One that does not is stopped again.
    pub fn start(&self, reach: Reach) -> Result<()> {
        let folder = reach.folder();
        let shown = folder.display();
        if reach == Reach::Itself {
            Folder::open(SOCKETS).and_then(|sockets| sockets.enter_or_make(".alone", 0o700)?.set_mode(0o700)).about(&shown)?;
        }
        // Of a server that was killed.
        let sockets = Folder::open(&folder).about(&shown)?;
        for name in [SOCKET, ".s.PGSQL.5432.lock"] {
            sockets.remove(name)?;
        }
        let mut command = Command::new(format!("{PROGRAMS}/postgres"));
        command.args(["-D", CLUSTER, "-c", &format!("config_file={IMAGES}/postgresql.conf")]);
        if reach == Reach::Itself {
            // These come before the file's.
            command.args(["-c", &format!("unix_socket_directories={shown}"), "-c", "unix_socket_permissions=0700"]);
        }
        let (said, says) = std::io::pipe()?;
        command.stdin(Stdio::null()).stdout(says.try_clone()?).stderr(says).process_group(0);
        *lock(&self.process) = Some(command.spawn().about("postgres")?);
        // Its ends of the pipe are the server's alone from here on.
        drop(command);
        let lines = Arc::clone(&self.lines);
        lock(&lines).clear();
        std::thread::spawn(move || {
            for line in BufReader::new(said).split(b'\n').map_while(Result::ok) {
                let line = String::from_utf8_lossy(&line).into_owned();
                eprintln!("{line}");
                let mut lines = lock(&lines);
                lines.push_back(line);
                if lines.len() > KEPT {
                    lines.pop_front();
                }
            }
        });
        let ready = self.wait_until_it_answers(reach);
        if ready.is_err() {
            self.stop();
        }
        ready
    }

    fn wait_until_it_answers(&self, reach: Reach) -> Result<()> {
        let until = Instant::now() + READY;
        while Instant::now() < until {
            if !self.runs() {
                return Err(Refusal::new("EIO", format!("the database server did not start: {}", self.last_words())));
            }
            if reach.session("postgres", Duration::from_secs(5)).and_then(|mut session| session.query("select 1")).is_ok() {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        Err(Refusal::new("ETIMEDOUT", format!("the database server did not answer within {} seconds: {}", READY.as_secs(), self.last_words())))
    }

    pub fn runs(&self) -> bool {
        lock(&self.process).as_mut().is_some_and(|process| matches!(process.try_wait(), Ok(None)))
    }

    /// What it wrote last that says what is wrong.
    pub fn last_words(&self) -> String {
        // What it wrote at its end may still be on its way.
        std::thread::sleep(Duration::from_millis(100));
        let lines = lock(&self.lines);
        let is_wrong = |line: &&String| ["FATAL", "PANIC", "ERROR", "could not", "No space"].iter().any(|word| line.contains(word));
        let wrong: Vec<&String> = lines.iter().filter(is_wrong).collect();
        super::last(if wrong.is_empty() { lines.iter().collect() } else { wrong }.into_iter().map(String::as_str))
    }

    /// Ends every session, and then the server, with its files as they should be left.
    pub fn stop(&self) {
        drop(self.stopped());
    }

    /// The same, and nobody starts it again while the answer is kept.
    pub fn stopped(&self) -> MutexGuard<'_, Option<Child>> {
        let mut process = lock(&self.process);
        if let Some(mut child) = process.take() {
            for (signal, patience) in [(Signal::SIGINT, 15), (Signal::SIGQUIT, 5), (Signal::SIGKILL, 5)] {
                if ends(&mut child, Duration::ZERO) {
                    break;
                }
                let _ = i32::try_from(child.id()).map(|pid| kill(Pid::from_raw(pid), signal));
                if ends(&mut child, Duration::from_secs(patience)) {
                    break;
                }
            }
        }
        process
    }
}

fn ends(child: &mut Child, patience: Duration) -> bool {
    let until = Instant::now() + patience;
    loop {
        if !matches!(child.try_wait(), Ok(None)) {
            return true;
        }
        if Instant::now() >= until {
            return false;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}
