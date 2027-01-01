//! What the tabs show beside a conversation: how the server is, what its programs write, and the backups that are here.
//! The ready server's program says the first (`watch` in scripts/server), for as long as the page asks for it.

use std::collections::VecDeque;
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use anyhow::{Context as _, Result};
use serde::Serialize;
use serde_json::{Value, json};
use tilee_setup::{Event, State};
use tokio::io::AsyncWriteExt as _;
use tokio::sync::{Notify, mpsc, watch};
use tokio::task::AbortHandle;

use crate::computer::{Docker, Found, said};
use crate::page::Installer;
use crate::setup::{VOLUME, event, image, listen, starts_program};

/// Nobody looks any more when the page has not asked for so long. It asks again within a third of that.
const WITHOUT_PAGE: Duration = Duration::from_secs(60);
/// How long until Docker is asked again what is here.
const PAUSE: Duration = Duration::from_secs(3);
/// How long one answer of Docker's may take here. One that is being put out can owe it for ever.
const ANSWER: Duration = Duration::from_secs(60);
/// So many lines of a log are kept for the page.
const LINES: usize = 3000;

/// What is known of this computer and its Tilee.
#[derive(Clone, Default, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Known {
    /// `nothing`, `stopped`, `not-allowed` or `ready`; none before somebody has looked.
    pub docker: Option<&'static str>,
    /// Whether there is a Tilee; none while Docker, which has it, cannot be asked.
    pub has_tilee: Option<bool>,
    /// One whose setting up was broken off has a state that is empty.
    pub state: Option<State>,
    /// The ready server's program that is here cannot say how the server is: it is of a release from before 0.6.16. Its menu
    /// is what there is then.
    pub cannot_say: bool,
}

pub struct Look {
    /// Counts what was known, and what is.
    known: watch::Sender<(u64, Known)>,
    begun: AtomicBool,
    asked: Mutex<Instant>,
    /// Something was done, so that it may be different now.
    again: Notify,
    /// The Tilee is gone, or in another Docker from now on, and nothing may hold what is left of it.
    gone: watch::Sender<()>,
    logs: Mutex<Option<Log>>,
    written: watch::Sender<()>,
}

/// One of the logs, as it is written.
struct Log {
    of: String,
    /// The page has the lines of another run when this is not what it says.
    run: u64,
    /// How many lines were let go before the first of these.
    before: u64,
    lines: VecDeque<String>,
    writer: AbortHandle,
}

impl Drop for Log {
    fn drop(&mut self) {
        self.writer.abort();
    }
}

impl Default for Look {
    fn default() -> Self {
        Self {
            known: watch::channel((0, Known::default())).0,
            begun: false.into(),
            asked: Mutex::new(Instant::now()),
            again: Notify::new(),
            gone: watch::channel(()).0,
            logs: Mutex::new(None),
            written: watch::channel(()).0,
        }
    }
}

fn locked<T>(what: &Mutex<T>) -> MutexGuard<'_, T> {
    what.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Look {
    /// What is known once it is something else than what has this number, or after `patience`.
    pub async fn after(installer: &Arc<Installer>, seen: u64, patience: Duration) -> (u64, Known) {
        let look = &installer.look;
        *locked(&look.asked) = Instant::now();
        if !look.begun.swap(true, Ordering::Relaxed) {
            tokio::spawn(goes_on(installer.clone()));
        }
        let mut known = look.known.subscribe();
        let changed = known.wait_for(|(number, _)| *number != seen);
        if let Ok(Ok(known)) = tokio::time::timeout(patience, changed).await {
            return known.clone();
        }
        look.known.borrow().clone()
    }

    fn knows(&self, change: impl FnOnce(&mut Known)) {
        self.known.send_if_modified(|(number, known)| {
            let mut new = known.clone();
            change(&mut new);
            let is_new = new != *known;
            if is_new {
                (*number, *known) = (*number + 1, new);
            }
            is_new
        });
    }

    /// Has it look at everything at once.
    pub fn looks_again(&self) {
        self.again.notify_one();
    }

    /// Looks at another Docker from now on, in which the Tilee is that was in this one.
    pub fn follows(&self) {
        eprintln!("TRY {:?} follows", std::time::SystemTime::now());
        *locked(&self.logs) = None;
        self.gone.send_replace(());
        self.looks_again();
    }

    /// Lets go of everything that is part of a Tilee: it is deleted.
    pub fn lets_go(&self) {
        *locked(&self.logs) = None;
        self.knows(|known| (known.has_tilee, known.state, known.cannot_say) = (Some(false), None, false));
        self.gone.send_replace(());
    }

    fn is_wanted(&self) -> bool {
        locked(&self.asked).elapsed() < WITHOUT_PAGE
    }

    /// While the first setting up goes on, which says itself how far it is, there is nothing to see yet. Docker may be
    /// starting then, for the first time: that takes all that a small computer has, and each question more of it.
    fn has_to_see(&self, is_at_work: bool) -> bool {
        let known = &self.known.borrow().1;
        !is_at_work || known.docker.is_none() || known.state.as_ref().is_some_and(|state| !state.runs.is_empty())
    }
}

/// Looks at this computer for as long as the program is there, but only while somebody sees it.
async fn goes_on(installer: Arc<Installer>) {
    let look = &installer.look;
    let mut silent = 0;
    loop {
        let mut pause = PAUSE;
        if look.is_wanted() && look.has_to_see(installer.talk.is_running()) {
            // From here on, so that none is missed while Docker is still asked.
            let gone = look.gone.subscribe();
            let found = installer.computer.docker().await;
            let name = match &found {
                Found::Nothing => "nothing",
                Found::Stopped(_) => "stopped",
                Found::NotAllowed(_) => "not-allowed",
                Found::Ready(_) => "ready",
            };
            let has_tilee = match &found {
                Found::Ready(docker) => tokio::time::timeout(ANSWER, docker.has_tilee()).await.ok().flatten(),
                Found::Nothing => Some(false),
                Found::Stopped(_) | Found::NotAllowed(_) => None,
            };
            look.knows(|known| {
                known.docker = Some(name);
                known.has_tilee = has_tilee;
                if has_tilee != Some(true) {
                    (known.state, known.cannot_say) = (None, false);
                }
            });
            // Whatever is done here is seen at once all the same.
            if matches!(found, Found::Ready(_)) && has_tilee == Some(false) {
                (pause, silent) = (PAUSE * 5, 0);
            }
            if let (Found::Ready(docker), Some(true)) = (&found, has_tilee) {
                eprintln!("TRY {:?} listens, own {}", std::time::SystemTime::now(), docker.is_in_own_linux());
                let seen = gone.clone();
                let heard = listens(&installer, docker, gone).await;
                eprintln!("TRY {:?} listened, state {}, gone {:?}", std::time::SystemTime::now(), heard == Heard::State, seen.has_changed());
                match heard {
                    // Three times is no accident.
                    Heard::Nothing => silent += 1,
                    Heard::Refusal => silent = 3,
                    Heard::State => silent = 0,
                }
                look.knows(|known| known.cannot_say = silent >= 3);
            }
        }
        if silent >= 3 {
            pause = PAUSE * 20;
        }
        let _ = tokio::time::timeout(pause, look.again.notified()).await;
    }
}

/// What the ready server's program said when it was to say how the server is.
#[derive(Clone, Copy, PartialEq)]
enum Heard {
    Nothing,
    /// It does not know the command.
    Refusal,
    State,
}

/// Hears how the server is until that program ends, there is a newer one, this Tilee is `gone`, or nobody wants to know it
/// any more.
async fn listens(installer: &Arc<Installer>, docker: &Docker, mut gone: watch::Receiver<()>) -> Heard {
    let (look, image) = (&installer.look, image());
    let Ok(before) = tokio::time::timeout(ANSWER, docker.id_of(&image)).await else { return Heard::Nothing };
    if before.is_none() {
        return if installer.fetches_newest(docker).await.is_ok() { Heard::State } else { Heard::Refusal };
    }
    let mut newest = std::pin::pin!(async {
        // Without a connection the one that is here goes on meanwhile.
        while installer.fetches_newest(docker).await.is_err() {
            tokio::time::sleep(PAUSE * 100).await;
        }
        docker.id_of(&image).await
    });
    let Ok(Ok(mut program)) = tokio::time::timeout(ANSWER, starts_program(installer, docker, "", &["watch"])).await else { return Heard::Nothing };
    let (Some(output), Some(mut input)) = (program.stdout.take(), program.stdin.take()) else { return Heard::Nothing };
    let (says, mut lines) = mpsc::channel(16);
    listen(output, says);
    // Nobody reads what it complains about, and it must not wait for somebody who does.
    if let Some(mut complaints) = program.stderr.take() {
        tokio::spawn(async move { tokio::io::copy(&mut complaints, &mut tokio::io::sink()).await });
    }
    let (mut heard, mut has_newest) = (Heard::Nothing, false);
    loop {
        tokio::select! {
            line = lines.recv() => match line.as_deref().map(event) {
                None if heard == Heard::Refusal && !has_newest => {
                    look.knows(|known| known.cannot_say = true);
                    // The next one may know it, whether it comes by itself or with what somebody has done.
                    return tokio::select! {
                        id = &mut newest => if id == before { heard } else { Heard::State },
                        () = look.again.notified() => {
                            look.again.notify_one();
                            heard
                        }
                        () = tokio::time::sleep(WITHOUT_PAGE) => heard,
                    };
                }
                None => return heard,
                Some(Some(Event::State { state })) => {
                    heard = Heard::State;
                    look.knows(|known| (known.state, known.cannot_say) = (Some(*state), false));
                }
                Some(Some(Event::Stop { .. })) if heard == Heard::Nothing => heard = Heard::Refusal,
                Some(_) => {}
            },
            id = &mut newest, if !has_newest => {
                has_newest = true;
                if id != before {
                    return Heard::State;
                }
            }
            () = look.again.notified() => {
                if input.write_all(b"\n").await.is_err() {
                    return heard;
                }
                let _ = input.flush().await;
            }
            _ = gone.changed() => return heard,
            () = tokio::time::sleep(PAUSE) => if !look.is_wanted() {
                return heard;
            },
        }
    }
}

// ---- What the programs write

/// The program that did all of it, in place of a container's name.
const OWN_LOG: &str = "server.log";
/// It ends with its input, which is when nobody reads it any more.
const READS_OWN_LOG: &str = "tail -n 500 -F /tilee/server.log 2>/dev/null & cat >/dev/null; kill $!";

/// What came after the first `seen` lines of this run; none for a log that is not here.
pub async fn log(installer: &Arc<Installer>, of: &str, run: u64, seen: u64, patience: Duration) -> Option<Value> {
    let look = &installer.look;
    *locked(&look.asked) = Instant::now();
    let is_known = look.known.borrow().1.state.as_ref().is_some_and(|state| state.logs.iter().any(|log| log == of));
    if !is_known && of != OWN_LOG {
        return None;
    }
    let mut written = look.written.subscribe();
    if locked(&look.logs).as_ref().is_none_or(|log| log.of != of) {
        static RUNS: AtomicU64 = AtomicU64::new(1);
        let run = RUNS.fetch_add(1, Ordering::Relaxed);
        let writer = tokio::spawn(follows(installer.clone(), of.to_owned(), run)).abort_handle();
        *locked(&look.logs) = Some(Log { of: of.to_owned(), run, before: 0, lines: VecDeque::new(), writer });
    }
    let until = tokio::time::Instant::now() + patience;
    loop {
        written.borrow_and_update();
        if let Some(log) = &*locked(&look.logs)
            && log.of == of
        {
            let seen = if log.run == run { seen.max(log.before) } else { log.before };
            let lines: Vec<_> = log.lines.iter().skip(usize::try_from(seen - log.before).unwrap_or(LINES)).cloned().collect();
            if log.run != run || !lines.is_empty() || tokio::time::Instant::now() >= until {
                return Some(json!({ "run": log.run, "seen": seen + lines.len() as u64, "lines": lines }));
            }
        } else {
            // Another one is read in its place, or the Tilee is gone.
            return Some(json!({ "run": 0, "seen": 0, "lines": [] }));
        }
        let _ = tokio::time::timeout_at(until, written.changed()).await;
        // Often many come at once.
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// Keeps what this log says, also when its container starts anew, until nobody reads it.
async fn follows(installer: Arc<Installer>, of: String, run: u64) {
    let look = &installer.look;
    // Docker writes the time before each line of a container's.
    let mut last = String::new();
    while look.is_wanted() {
        if let Found::Ready(docker) = installer.computer.docker().await
            && let Ok(mut program) = reads(&docker, &of, &last).await
        {
            let (says, mut lines) = mpsc::channel(64);
            if let Some(output) = program.stdout.take() {
                listen(output, says.clone());
            }
            if let Some(output) = program.stderr.take() {
                listen(output, says);
            }
            let _input = program.stdin.take();
            let before = last.clone();
            while look.is_wanted() {
                let Ok(line) = tokio::time::timeout(PAUSE, lines.recv()).await else { continue };
                let Some(line) = line else { break };
                let line = line.trim_end();
                if of != OWN_LOG {
                    // What has none is Docker's own word, that there is no such container say.
                    let time = line.split(' ').next().unwrap_or_default();
                    if !time.starts_with(|c: char| c.is_ascii_digit()) || time <= before.as_str() {
                        continue;
                    }
                    if time > last.as_str() {
                        time.clone_into(&mut last);
                    }
                }
                writes(look, run, line);
            }
        }
        tokio::time::sleep(PAUSE).await;
    }
    let mut log = locked(&look.logs);
    if log.as_ref().is_some_and(|log| log.run == run) {
        *log = None;
    }
}

fn writes(look: &Look, run: u64, line: &str) {
    if let Some(log) = locked(&look.logs).as_mut().filter(|log| log.run == run) {
        log.lines.push_back(line.to_owned());
        if log.lines.len() > LINES {
            log.lines.pop_front();
            log.before += 1;
        }
    }
    look.written.send_replace(());
}

/// The program that says the last lines of a log and all that come, after this moment if there is one.
async fn reads(docker: &Docker, of: &str, after: &str) -> Result<tokio::process::Child> {
    let mount = format!("type=volume,source={VOLUME},target=/tilee,readonly");
    let image = image();
    let args = if of == OWN_LOG {
        // Docker would make the volume.
        said(&mut docker.command(&["volume", "inspect", VOLUME])).await?;
        vec!["run", "--rm", "--interactive", "--network", "none", "--log-driver", "none", "--pull", "never", "--mount", &mount, "--entrypoint", "sh", &image, "-c", READS_OWN_LOG]
    } else if after.is_empty() {
        vec!["logs", "--follow", "--timestamps", "--tail", "500", of]
    } else {
        vec!["logs", "--follow", "--timestamps", "--since", after, of]
    };
    docker.command(&args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().context("docker")
}

// ---- The backups

/// Those in this folder, the newest first.
pub fn backups(folder: &Path) -> Value {
    let mut found: Vec<_> = std::fs::read_dir(folder)
        .into_iter()
        .flatten()
        .filter_map(|file| {
            let file = file.ok()?;
            let name = file.file_name().into_string().ok().filter(|name| name.ends_with(".tar"))?;
            let about = file.metadata().ok()?;
            Some((about.modified().ok()?, name, about.len()))
        })
        .collect();
    found.sort_unstable();
    let found =
        found.into_iter().rev().map(|(at, name, size)| json!({ "name": name, "size": size, "at": jiff::Timestamp::try_from(at).map(|at| at.to_string()).unwrap_or_default() }));
    json!({ "folder": folder.display().to_string(), "files": found.collect::<Value>() })
}
