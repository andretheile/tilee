//! The service of one user: it decides who may have what started, and when nothing of the user may be left.

use std::collections::BTreeSet;
use std::fmt::Display;
use std::io;
use std::os::fd::{AsFd as _, OwnedFd};
use std::os::unix::net::{UnixListener, UnixStream};
use std::process::{Child, ExitCode};
use std::time::{Duration, Instant};

use nix::unistd::geteuid;
use rustix::event::{PollFd, PollFlags, Timespec, poll};
use rustix::net::sockopt::socket_peercred;
use rustix::pipe::{PipeFlags, pipe_with};
use serde::{Deserialize, Serialize};
use tilee_log::Log;

use super::hold::{Hold, READY, RUNS};
use super::{Answer, Control, MAX_FILES, MAX_NUMBER, Program, Reason, Request, end, environment, fresh};
use crate::agents;
use crate::ids::{Account, Ids};
use crate::processes;
use crate::refusal::{Refusal, Result};
use crate::step::{self, Step};
use crate::wire::{self, Incoming, borrowed};

/// Codex's environment, which its bridge asks for. The program is the image's, and nothing else counts as it.
pub(super) const ENVIRONMENT: [&str; 4] = ["/usr/local/bin/codex", "exec-server", "--listen", "stdio"];

/// Who may ask a service for what.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Rules {
    /// The runner's user. It may have every process of the user ended.
    pub runner: u32,
    /// What it may have started: these programs, by their full paths; None: any.
    pub starts: Option<Vec<String>>,
    /// The users of the agents' CLIs, for a user that runs their commands: they may have anything started, from
    /// a process of the run that the runner has named.
    pub agents: BTreeSet<u32>,
    /// Nothing of the user stays when the last program that was asked for has ended.
    pub ends_when_idle: bool,
    /// A run starts with nothing of the ones before ([`fresh`]).
    pub fresh: bool,
}

/// One service, which is started with its listening socket, as root or with its ids. It answers with one letter
/// once it takes requests.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Serve {
    pub user: String,
    /// The id that keeps it from its user's signals ([`Ids`]).
    pub keeper: Option<u32>,
    pub rules: Rules,
}

/// Who asks has this long for its request.
const REQUEST: Duration = Duration::from_secs(10);
/// So many requests of one user may be on their way at once.
const MAX_WAITING: usize = 64;

/// Somebody whose request is not whole yet.
struct Caller {
    socket: UnixStream,
    pid: i32,
    uid: u32,
    until: Instant,
    request: Incoming,
}

/// A process that holds a program ([`Hold`]).
struct Held {
    child: Child,
    socket: UnixStream,
    /// The program is Codex's environment.
    is_environment: bool,
    /// The program and all it left have ended; the process itself is about to.
    is_over: bool,
}

/// The time between two ends of every process of the user.
///
/// A process that holds a program does not belong to the user, so an end does not reach it. One that is about
/// to start its program must not do so any more: the end leaves a mark that every program of this stretch looks
/// for at the last moment.
struct Stretch {
    mark: OwnedFd,
    marker: OwnedFd,
}

impl Stretch {
    fn new() -> rustix::io::Result<Self> {
        pipe_with(PipeFlags::CLOEXEC | PipeFlags::NONBLOCK).map(|(mark, marker)| Self { mark, marker })
    }

    /// Leaves the mark. Without a new stretch the marked one stays, and nothing starts until an end has one.
    fn end(&mut self, next: rustix::io::Result<Self>) {
        let _ = rustix::io::write(&self.marker, b"e");
        if let Ok(next) = next {
            *self = next;
        }
    }
}

impl Step for Serve {
    const NAME: &'static str = "serve";

    fn run(self, files: Vec<OwnedFd>, starter: UnixStream) -> ExitCode {
        let Self { user, keeper, rules } = self;
        let served = (|| {
            let account = Account::of(&user)?;
            let ids = if geteuid().is_root() { account.enter(keeper)? } else { Ids { user: account.uid, keeper } };
            ids.take()?;
            let listener = files.into_iter().next().ok_or_else(|| Refusal::new("EINVAL", "it was given no socket"))?;
            let mut service = Service::new(account, ids, rules, listener.into())?;
            // The start waits for this, and nobody waits for a service that was started again.
            let _ = rustix::io::write(&starter, b"1");
            drop(starter);
            service.listen()
        })();
        if let Err::<(), Refusal>(refusal) = served {
            eprintln!("board-start: the {user} service failed: {refusal}");
        }
        ExitCode::FAILURE
    }
}

struct Service {
    log: Log,
    of: Account,
    ids: Ids,
    rules: Rules,
    listener: UnixListener,
    waiting: Vec<Caller>,
    held: Vec<Held>,
    stretch: Stretch,
    /// The processes of the run whose commands this user runs, and how many of Codex's environments it has.
    roots: Vec<i32>,
    bridged: usize,
    /// Something was started since the last end.
    is_used: bool,
}

impl Service {
    fn new(of: Account, ids: Ids, rules: Rules, listener: UnixListener) -> Result<Self> {
        listener.set_nonblocking(true)?;
        let mut service = Self {
            log: Log::to_stdout(),
            of,
            ids,
            rules,
            listener,
            waiting: Vec::new(),
            held: Vec::new(),
            stretch: Stretch::new()?,
            roots: Vec::new(),
            bridged: 0,
            is_used: false,
        };
        service.say("exec.listening", &[]);
        if service.rules.fresh {
            // The container may have ended in the middle of a run.
            service.end("start", None);
        }
        Ok(service)
    }

    fn say(&self, event: &str, more: &[(&str, &dyn Display)]) {
        let mut fields: Vec<(&str, &dyn Display)> = vec![("service", &self.of.name)];
        fields.extend(more);
        self.log.info(event, &fields);
    }

    /// Returns only when the service cannot go on.
    fn listen(&mut self) -> Result<()> {
        loop {
            self.wait()?;
            self.take_notice();
            if self.is_used && self.held.is_empty() && self.rules.ends_when_idle {
                self.end("idle", None);
            }
            self.accept();
            for caller in std::mem::take(&mut self.waiting) {
                self.hear(caller);
            }
        }
    }

    /// Until something has come, or a time is up.
    fn wait(&self) -> Result<()> {
        let mut waits = vec![PollFd::new(&self.listener, PollFlags::IN)];
        waits.extend(self.waiting.iter().map(|caller| PollFd::new(&caller.socket, PollFlags::IN)));
        waits.extend(self.held.iter().filter(|held| !held.is_over).map(|held| PollFd::new(&held.socket, PollFlags::IN)));
        let mut limit = self.waiting.iter().map(|caller| caller.until.saturating_duration_since(Instant::now())).min();
        if self.held.iter().any(|held| held.is_over) {
            limit = Some(Duration::from_millis(5));
        }
        let limit = limit.map(|limit| Timespec { tv_sec: limit.as_secs().try_into().unwrap_or(1), tv_nsec: limit.subsec_nanos().into() });
        match poll(&mut waits, limit.as_ref()) {
            Ok(_) | Err(rustix::io::Errno::INTR) => Ok(()),
            Err(error) => Err(error.into()),
        }
    }

    /// Takes in what the programs' holders have said.
    fn take_notice(&mut self) {
        for held in &mut self.held {
            let mut said = [0; 8];
            while !held.is_over {
                match rustix::io::read(&held.socket, &mut said) {
                    Ok(0) => held.is_over = true,
                    Ok(got) => self.bridged += usize::from(held.is_environment && said[..got].contains(&RUNS)),
                    Err(rustix::io::Errno::INTR) => {}
                    Err(rustix::io::Errno::AGAIN) => break,
                    Err(_) => held.is_over = true,
                }
            }
        }
        self.held.retain_mut(|held| !held.is_over || matches!(held.child.try_wait(), Ok(None)));
    }

    fn accept(&mut self) {
        while let Ok((socket, _)) = self.listener.accept() {
            let Ok(peer) = socket_peercred(&socket) else { continue };
            let (pid, uid) = (peer.pid.as_raw_nonzero().get(), peer.uid.as_raw());
            let caller = Caller { socket, pid, uid, until: Instant::now() + REQUEST, request: Incoming::default() };
            if uid != self.rules.runner && !self.rules.agents.contains(&uid) {
                self.refuse(&caller, format!("uid {uid} may not ask the {} service", self.of.name), None);
            } else if self.waiting.iter().filter(|other| other.uid == uid).count() >= MAX_WAITING {
                self.refuse(&caller, format!("uid {uid} asks the {} service for too much at once", self.of.name), None);
            } else if caller.socket.set_nonblocking(true).is_ok() {
                self.waiting.push(caller);
            }
        }
    }

    fn refuse(&self, caller: &Caller, refused: String, reason: Option<Reason>) {
        self.say("exec.refused", &[("uid", &caller.uid), ("reason", &refused)]);
        answer(caller, &Answer::Refused { refused, reason });
    }

    /// Takes in what has come of a request, and does it once it is whole.
    fn hear(&mut self, mut caller: Caller) {
        match caller.request.take(&caller.socket) {
            Ok(true) => {}
            Err(error) if error.kind() == io::ErrorKind::WouldBlock && Instant::now() < caller.until => return self.waiting.push(caller),
            Ok(false) if Instant::now() < caller.until => return self.waiting.push(caller),
            Ok(false) => return self.refuse(&caller, "the request took too long".to_owned(), None),
            Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => return,
            Err(error) => return self.refuse(&caller, format!("the request did not come whole: {error}"), None),
        }
        let _ = caller.socket.set_nonblocking(false);
        let (request, files) = std::mem::take(&mut caller.request).read::<Request>();
        // What was asked for before has been answered: a program that has ended is none any more.
        self.take_notice();
        match request {
            Ok(Request::Control(control)) => self.control(&caller, control),
            Ok(Request::Program(program)) => match self.may_start(&caller, &program, files.len()) {
                Ok(()) => self.start(&caller, program, &files),
                Err((problem, reason)) => self.refuse(&caller, problem, reason),
            },
            Err(_) => self.refuse(&caller, "the request is neither a program to start nor anything else this service does".to_owned(), None),
        }
    }

    fn control(&mut self, caller: &Caller, control: Control) {
        let runs_commands = !self.rules.agents.is_empty();
        let done = match control {
            _ if caller.uid != self.rules.runner => None,
            Control::EndAll => {
                let done = self.end("asked", Some(caller.uid));
                Some(Answer::AllEnded { ended: done.ended, left: done.left })
            }
            Control::Roots { pids } if runs_commands => {
                self.roots = pids.into_iter().filter(|&pid| pid > 1).take(64).collect();
                self.bridged = 0;
                let named = self.roots.iter().map(ToString::to_string).collect::<Vec<_>>().join(",");
                self.say("exec.roots", &[("pids", if named.is_empty() { &"none" } else { &named })]);
                Some(Answer::Roots { roots: self.roots.len() })
            }
            Control::Bridged if runs_commands => Some(Answer::Bridged { bridged: self.bridged }),
            Control::Roots { .. } | Control::Bridged => None,
        };
        match done {
            Some(done) => answer(caller, &done),
            None => self.refuse(caller, format!("uid {} may not ask the {} service for this", caller.uid, self.of.name), None),
        }
    }

    /// Why this program may not be started for this caller.
    fn may_start(&self, caller: &Caller, program: &Program, files: usize) -> Result<(), (String, Option<Reason>)> {
        let (user, uid) = (&self.of.name, caller.uid);
        let no = |problem: String| Err((problem, None));
        let Some(argv0) = program.argv.first().filter(|argv0| !argv0.0.is_empty()) else { return no("a program has a name".to_owned()) };
        let texts = program.argv.iter().chain(program.env.values()).chain([&program.cwd]);
        if texts.into_iter().any(wire::Bytes::has_zero) || program.env.keys().any(|name| name.is_empty() || name.contains(['=', '\0'])) {
            return no("a program's arguments, environment and folder hold no zero byte".to_owned());
        }
        if !std::path::Path::new(&program.cwd).is_absolute() {
            return no("a program's folder is an absolute path".to_owned());
        }
        let numbers: BTreeSet<_> = program.fds.iter().collect();
        if program.fds.len() > MAX_FILES || numbers.len() != program.fds.len() || !program.fds.iter().all(|number| (0..=MAX_NUMBER).contains(number)) {
            return no(format!("a program's files have at most {MAX_FILES} different numbers from 0 to {MAX_NUMBER}"));
        }
        if files != program.fds.len() {
            return no("a request brings one file for each number".to_owned());
        }
        if uid == self.rules.runner {
            return match &self.rules.starts {
                Some(these) if !these.iter().any(|this| argv0.0 == this.as_str()) => {
                    let asked: String = argv0.0.to_string_lossy().chars().take(200).collect();
                    no(format!("uid {uid} may start only {} as {user}, not {asked}", if these.is_empty() { "nothing".to_owned() } else { these.join(", ") }))
                }
                _ => Ok(()),
            };
        }
        if !processes::chain(caller.pid).iter().any(|pid| self.roots.contains(pid)) {
            return Err((format!("the asking process does not belong to the run whose commands {user} runs"), Some(Reason::NotInRun)));
        }
        Ok(())
    }

    fn start(&mut self, caller: &Caller, mut program: Program, files: &[OwnedFd]) {
        let ready = self.make_ready().and_then(|()| self.furnish(&mut program));
        if let Err(problem) = ready {
            return self.refuse(caller, format!("the {} service did not start the run: {problem}", self.of.name), None);
        }
        let is_environment = program.argv.iter().map(|arg| arg.0.to_str()).eq(ENVIRONMENT.map(Some));
        self.is_used = true;
        match self.hold(caller, program, files) {
            Ok((child, socket)) => self.held.push(Held { child, socket, is_environment, is_over: false }),
            Err(Refusal { code, message }) => {
                self.say("exec.start-failed", &[("uid", &caller.uid), ("error", &message)]);
                answer(caller, &Answer::Failed { error: code, message });
            }
        }
    }

    /// Before the first run after another: nothing of the user is there.
    fn make_ready(&mut self) -> Result<()> {
        if !self.rules.fresh || self.held.iter().any(|held| !held.is_over) {
            return Ok(());
        }
        let done = self.end("before-run", None);
        if done.left > 0 {
            return Err(Refusal::new("EBUSY", format!("{} processes of {} are still there", done.left, self.of.name)));
        }
        match done.home.first() {
            Some(problem) => Err(Refusal::new("ENOTEMPTY", format!("what the last run left in its home could not be removed ({problem})"))),
            None => Ok(()),
        }
    }

    /// The environment that this user's programs have, from the one that was asked for.
    fn furnish(&self, program: &mut Program) -> Result<()> {
        let Account { name: user, uid, home, .. } = &self.of;
        let env = &mut program.env;
        environment::keep_secrets_from(user, env);
        let mut set = |name: &str, value: wire::Bytes| env.insert(name.to_owned(), value);
        set("HOME", home.into());
        set("USER", user.into());
        set("LOGNAME", user.into());
        if agents::of_user(user).is_some() {
            match fresh::compile_cache(home, *uid) {
                Some(cache) => set(environment::CACHE, cache.into()),
                None => set(environment::NO_CACHE, "1".into()),
            };
        }
        if self.rules.fresh {
            set("TMPDIR", fresh::temporary(home, *uid).map_err(|refusal| refusal.about("no temporary folder"))?.into());
            // Not even a module that got into its home is loaded.
            set("PYTHONNOUSERSITE", "1".into());
        }
        Ok(())
    }

    /// Starts the process that holds the program, and waits until no process of the user can reach it. One that
    /// was ended or stopped before that is followed by another.
    fn hold(&self, caller: &Caller, program: Program, files: &[OwnedFd]) -> Result<(Child, UnixStream)> {
        let mut all = vec![caller.socket.as_fd(), self.stretch.mark.as_fd()];
        all.extend(borrowed(files));
        let hold = Hold { ids: self.ids, program };
        let mut problem = Refusal::new("EAGAIN", format!("the {} service could not start it", self.of.name));
        for _ in 0..5 {
            let mut started = match step::start(&hold, &self.of.name, &all) {
                Ok(started) => started,
                Err(error) => {
                    problem = Refusal::from(error).about(format_args!("the {} service could not start it", self.of.name));
                    std::thread::sleep(Duration::from_millis(50));
                    continue;
                }
            };
            let mut letter = [0];
            started.socket.set_read_timeout(Some(Duration::from_secs(5)))?;
            if matches!(rustix::io::retry_on_intr(|| rustix::io::read(&started.socket, &mut letter)), Ok(1)) && letter == [READY] {
                started.socket.set_nonblocking(true)?;
                return Ok((started.child, started.socket));
            }
            let _ = started.child.kill();
            let _ = started.child.wait();
        }
        Err(problem)
    }

    /// Ends every process of the user, and removes what it left where that is the rule.
    fn end(&mut self, why: &str, by: Option<u32>) -> Done {
        // First the mark, then the signal: a start that looks for the mark later is refused, and one that looked
        // before is already the user's alone, whom the signal reaches.
        self.stretch.end(Stretch::new());
        let ended = end::every_process(self.ids).unwrap_or_else(|refusal| {
            self.say("exec.end-failed", &[("why", &why), ("error", &refusal)]);
            // It counts as one that left processes; whoever asked then starts nothing beside them.
            end::Ended { left: processes::of_user(self.ids.user).len().max(1), ..end::Ended::default() }
        });
        for held in &mut self.held {
            held.is_over = true;
        }
        self.is_used = false;
        if ended != end::Ended::default() || by.is_some() {
            let by = by.map_or_else(|| "itself".to_owned(), |uid| uid.to_string());
            self.say("exec.ended-all", &[("why", &why), ("processes", &ended.ended), ("left", &ended.left), ("refused", &ended.refused), ("by", &by)]);
        }
        let mut home = Vec::new();
        if self.rules.fresh && ended.left == 0 {
            let left = fresh::clear(&self.of.home, self.ids.user);
            if left != fresh::Left::default() {
                let few = |problems: &[String]| problems.iter().take(3).cloned().collect::<Vec<_>>().join("; ");
                self.say("exec.clear-incomplete", &[("why", &why), ("home", &few(&left.home)), ("elsewhere", &few(&left.elsewhere))]);
            }
            home = left.home;
        }
        Done { ended: ended.ended, left: ended.left, home }
    }
}

/// What an end came to; `home` is what stayed in the home.
struct Done {
    ended: usize,
    left: usize,
    home: Vec<String>,
}

fn answer(caller: &Caller, answer: &Answer) {
    // Whoever asked may be gone, and is not waited for.
    let _ = caller.socket.set_write_timeout(Some(Duration::from_secs(1)));
    let _ = wire::send(&caller.socket, answer, &[]);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_end_marks_its_stretch_and_the_next_one_is_unmarked() {
        let is_marked = |stretch: &Stretch| {
            let mut look = [PollFd::new(&stretch.mark, PollFlags::IN)];
            poll(&mut look, Some(&Timespec::default())).unwrap() == 1
        };
        let mut stretch = Stretch::new().unwrap();
        let held = stretch.mark.try_clone().unwrap();
        assert!(!is_marked(&stretch));
        stretch.end(Stretch::new());
        assert!(!is_marked(&stretch));
        let mut old = [PollFd::new(&held, PollFlags::IN)];
        assert_eq!(poll(&mut old, Some(&Timespec::default())).unwrap(), 1);
        // Without a new one nothing may start until an end has one again.
        stretch.end(Err(rustix::io::Errno::MFILE));
        assert!(is_marked(&stretch));
        stretch.end(Err(rustix::io::Errno::MFILE));
        assert!(is_marked(&stretch));
        stretch.end(Stretch::new());
        assert!(!is_marked(&stretch));
    }
}
