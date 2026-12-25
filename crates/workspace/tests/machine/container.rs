//! A workspace's container without Docker: namespaces, the image's users and a start as root with three rights.

use std::io::{BufRead as _, BufReader, Read as _, Write as _};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Output, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, channel};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

const TESTS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/machine");
/// Nothing here takes so long.
const LIMIT: Duration = Duration::from_secs(60);

/// What every container of this run is made from. It goes when the tests' process does.
struct Image {
    pid: u32,
    _held: (Child, ChildStdin),
}

fn image() -> &'static Image {
    static IMAGE: OnceLock<Image> = OnceLock::new();
    IMAGE.get_or_init(|| {
        assert!(rustix::process::geteuid().is_root(), "these tests need root, to become the image's users");
        let program = Path::new(env!("CARGO_BIN_EXE_tilee-workspace"));
        let mut made = Command::new("unshare")
            .args(["--mount", "sh", &format!("{TESTS}/image.sh")])
            .args([program, &program.with_file_name("examples").join("stand-in")])
            .arg(concat!(env!("CARGO_MANIFEST_DIR"), "/../../docker"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut said = String::new();
        BufReader::new(made.stdout.take().unwrap()).read_line(&mut said).unwrap();
        assert_eq!(said, "made\n", "the image could not be made");
        let stdin = made.stdin.take().unwrap();
        Image { pid: made.id(), _held: (made, stdin) }
    })
}

/// How a container is started.
pub struct Start<'a> {
    /// What is done in it before, by a shell as root.
    pub before: &'a str,
    pub rights: &'a str,
    pub privileges: &'a str,
    /// `NAME=value`, without a space.
    pub env: &'a str,
    pub args: &'a [&'a str],
}

pub const RUNNER: [&str; 2] = ["/opt/board/bin/stand-in", "runner"];

impl Default for Start<'_> {
    fn default() -> Self {
        Self { before: "", rights: ",+setuid,+setgid,+net_admin", privileges: "--no-new-privs", env: "", args: &RUNNER }
    }
}

pub struct Container {
    started: Child,
    /// Its first process, seen from here.
    init: u32,
    log: Arc<Mutex<String>>,
    serving: Mutex<Vec<Child>>,
}

impl Start<'_> {
    fn spawn(&self) -> Child {
        let mut command = Command::new("sh");
        command.args([&format!("{TESTS}/run.sh"), &image().pid.to_string(), self.before, self.rights]).args(self.args);
        command.env("BOOT_ENV", self.env).env("BOOT_PRIVS", self.privileges);
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap()
    }

    /// What a start that has to fail says.
    pub fn refusal(&self) -> String {
        let mut started = self.spawn();
        let _runs = started.stdin.take();
        let Output { status, stdout, stderr } = started.wait_with_output().unwrap();
        assert!(!status.success(), "it started: {}", String::from_utf8_lossy(&stdout));
        String::from_utf8(stderr).unwrap()
    }

    pub fn container(&self) -> Container {
        let mut started = self.spawn();
        let log = Arc::new(Mutex::new(String::new()));
        let (stdout, stderr) = (started.stdout.take().unwrap(), started.stderr.take().unwrap());
        for from in [Box::new(stdout) as Box<dyn std::io::Read + Send>, Box::new(stderr)] {
            let log = Arc::clone(&log);
            std::thread::spawn(move || {
                for line in BufReader::new(from).lines().map_while(Result::ok) {
                    let mut log = log.lock().unwrap();
                    log.push_str(&line);
                    log.push('\n');
                }
            });
        }
        let mut container = Container { started, init: 0, log, serving: Mutex::default() };
        eventually("it starts", || container.log().contains("start.runner") || container.started.try_wait().unwrap().is_some_and(|status| panic!("it ended: {status}")));
        // Below run.sh, what is the first process in there is the child of `unshare`.
        let child_of = |pid: u32| Command::new("pgrep").args(["-f", "-P", &pid.to_string(), "unshare|tini"]).output().unwrap().stdout;
        let read = |pid: Vec<u8>| String::from_utf8(pid).unwrap().trim().parse().unwrap();
        container.init = read(child_of(read(child_of(container.started.id()))));
        container
    }
}

impl Drop for Container {
    fn drop(&mut self) {
        drop(self.started.stdin.take());
        let _ = self.started.wait();
        for mut child in self.serving.get_mut().unwrap().drain(..) {
            let _ = child.wait();
        }
        if std::thread::panicking() {
            let log = self.log();
            eprintln!("--- the container's log\n{}---", log.split_once("start.runner").map_or(&*log, |(_, since)| since));
        }
    }
}

impl Container {
    pub fn workspace() -> Self {
        Start::default().container()
    }

    pub fn log(&self) -> String {
        self.log.lock().unwrap().clone()
    }

    pub fn wait_for(&self, text: &str) {
        eventually(&format!("the log says {text:?}"), || self.log().contains(text));
    }

    /// A command in the container, as `docker exec` starts one: as root, or as somebody with all their groups.
    pub fn command(&self, user: &str, argv: &[&str]) -> Command {
        let mut command = Command::new("nsenter");
        command.args([&format!("--target={}", self.init), "--mount", "--net", "--pid", "--root", "--wdns=/"]);
        if user != "root" {
            command.args(["setpriv", &format!("--reuid={user}"), &format!("--regid={user}"), "--init-groups", "--no-new-privs", "--bounding-set=-all", "--inh-caps=-all"]);
        }
        // `setpriv` still has root's rights when it starts something, and `env` has none.
        command.args(["env", "-i", "PATH=/usr/sbin:/usr/bin:/sbin:/bin", "LANG=C.UTF-8"]).args(argv).stdin(Stdio::null());
        command
    }

    /// What a command wrote, and how it ended.
    pub fn run(&self, user: &str, argv: &[&str]) -> Ran {
        self.command(user, argv).output().unwrap().into()
    }

    /// As root, for what a test looks at.
    pub fn sh(&self, script: &str) -> String {
        let ran = self.run("root", &["sh", "-euc", script]);
        assert_eq!(ran.code, 0, "{script}: {}", ran.err);
        ran.out
    }

    /// The processes of a user but its service's and what ends them, by what they were started with, and those that the
    /// service split off from itself for a program by their own names. One that is ending has let go of what it was
    /// started with already, and stands there by its program's name in brackets until it is gone.
    pub fn processes_of(&self, user: &str) -> Vec<String> {
        let listed = self.run("root", &["ps", "-o", "comm=", "-o", "args=", "-u", user]).out;
        let service = [format!("tilee-workspace serve {user}"), format!("tilee-workspace keep {user}")];
        let other = |line: &str| {
            let (name, args) = line.trim().split_once(' ')?;
            match (name, args.trim()) {
                (_, args) if args.ends_with("<defunct>") || args.starts_with('[') => None,
                (name, args) if service.iter().any(|service| service == args) => ["tilee-hold", "tilee-program"].contains(&name).then(|| name.to_owned()),
                (_, args) => Some(args.to_owned()),
            }
        };
        listed.lines().filter_map(other).collect()
    }

    /// The same without what held a program for the service, which goes a moment after the program's end is known.
    pub fn left_by_programs(&self, user: &str) -> Vec<String> {
        self.processes_of(user).into_iter().filter(|name| name != "tilee-hold").collect()
    }

    /// What the runner alone asks a service for, and the answer.
    pub fn control(&self, service: &str, control: Value) -> Value {
        self.ask_with("runner", service, 0, &format!("{control}\n")).answer()
    }

    /// Has the runner start an agent's CLI, which starts this command in a run whose commands run as `service`.
    pub fn agent(&self, cli: &str, service: &str, argv: &[&str], env: &[(&str, &str)]) -> Asked {
        static RUNS: AtomicUsize = AtomicUsize::new(0);
        let named = format!("/tmp/named-{}", RUNS.fetch_add(1, Ordering::Relaxed));
        let mut cli_s = program(&[&["/opt/board/bin/stand-in", "after", &named], argv].concat());
        cli_s["env"]["PATH"] = "/opt/board/shim:/usr/bin:/bin".into();
        cli_s["env"]["BOARD_RUN_MODE"] = if service == "work" { "builder" } else { "assistant" }.into();
        for (name, value) in env {
            cli_s["env"][name] = (*value).into();
        }
        let asked = self.ask("runner", cli, &cli_s);
        assert_eq!(self.control(service, json!({ "control": "roots", "pids": [asked.pid()] })), json!({ "roots": 1 }));
        self.sh(&format!("touch {named}"));
        asked
    }

    pub fn ask(&self, who: &str, service: &str, request: &Value) -> Asked {
        self.ask_with(who, service, 3, &format!("{request}\n"))
    }

    /// Sends a service any text, with so many files.
    pub fn ask_with(&self, who: &str, service: &str, files: usize, line: &str) -> Asked {
        self.ask_giving(who, service, files, line, "")
    }

    fn ask_giving(&self, who: &str, service: &str, files: usize, line: &str, input: &str) -> Asked {
        Asked::start(self.command(who, &["/opt/board/bin/stand-in", "ask", service, &files.to_string(), line, input]))
    }

    /// Has the runner ask one of the image's helpers, and answers what it says.
    pub fn helper(&self, service: &str, name: &str, request: &Value) -> Value {
        self.helper_in(service, name, "/", request)
    }

    pub fn helper_in(&self, service: &str, name: &str, folder: &str, request: &Value) -> Value {
        let mut program = program(&[&format!("/opt/board/runner/exec/{name}")]);
        program["cwd"] = folder.into();
        let ran = self.ask_giving("runner", service, 3, &format!("{program}\n"), &request.to_string()).end();
        serde_json::from_str(&ran.out).unwrap_or_else(|_| panic!("{ran:?}"))
    }

    /// Has the runner say these lines to one of the helpers, and answers what it says, line by line.
    pub fn helper_says(&self, service: &str, name: &str, lines: &str) -> Vec<Value> {
        let program = program(&[&format!("/opt/board/runner/exec/{name}")]);
        let ran = self.ask_giving("runner", service, 3, &format!("{program}\n"), lines).end();
        ran.out.lines().map(|line| serde_json::from_str(line).unwrap_or_else(|_| panic!("{ran:?}"))).collect()
    }

    /// Has the runner start a script as somebody, and waits for its end.
    pub fn script(&self, service: &str, script: &str) -> Ran {
        self.ask("runner", service, &program(&["/bin/sh", "-c", script])).end()
    }

    /// Has somebody listen on an address until the container goes, and tell everybody who comes who it is.
    pub fn serve(&self, user: &str, address: &str) {
        let mut child = self.command(user, &["/opt/board/bin/stand-in", "listen", address]).stdout(Stdio::piped()).spawn().unwrap();
        let mut said = String::new();
        BufReader::new(child.stdout.take().unwrap()).read_line(&mut said).unwrap();
        assert_eq!(said, "listening\n");
        self.serving(child);
    }

    /// Whoever runs until the container goes.
    pub fn serving(&self, child: Child) {
        self.serving.lock().unwrap().push(child);
    }

    /// What somebody hears who connects to an address, or why it does not work.
    pub fn connect(&self, user: &str, address: &str) -> String {
        self.run(user, &["/opt/board/bin/stand-in", "connect", address]).out.trim().to_owned()
    }
}

/// A program for a service, in the root folder with an empty environment.
pub fn program(argv: &[&str]) -> Value {
    json!({ "argv": argv, "env": { "PATH": "/usr/bin:/bin" }, "cwd": "/" })
}

#[derive(Debug)]
pub struct Ran {
    pub code: i32,
    pub out: String,
    pub err: String,
}

impl From<Output> for Ran {
    fn from(output: Output) -> Self {
        use std::os::unix::process::ExitStatusExt as _;
        let text = |bytes: Vec<u8>| String::from_utf8_lossy(&bytes).into_owned();
        let code = output.status.code().or(output.status.signal().map(|signal| -signal)).unwrap();
        Self { code, out: text(output.stdout), err: text(output.stderr) }
    }
}

/// A request that a service has.
pub struct Asked {
    child: Child,
    say: Option<ChildStdin>,
    answers: Receiver<Value>,
    wrote: Arc<Mutex<String>>,
}

impl Asked {
    fn start(mut command: Command) -> Self {
        let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        let (tell, answers) = channel();
        let stdout = BufReader::new(child.stdout.take().unwrap());
        std::thread::spawn(move || {
            for line in stdout.lines().map_while(Result::ok) {
                let _ = tell.send(serde_json::from_str(&line).unwrap_or(Value::String(line)));
            }
        });
        let wrote = Arc::new(Mutex::new(String::new()));
        let (mut stderr, text) = (child.stderr.take().unwrap(), Arc::clone(&wrote));
        std::thread::spawn(move || {
            let mut data = [0; 4096];
            while let Ok(got @ 1..) = stderr.read(&mut data) {
                text.lock().unwrap().push_str(&String::from_utf8_lossy(&data[..got]));
            }
        });
        Self { say: child.stdin.take(), child, answers, wrote }
    }

    /// The service's next answer.
    pub fn answer(&self) -> Value {
        self.answers.recv_timeout(LIMIT).unwrap_or_else(|_| panic!("no answer came; it wrote {:?}", self.wrote()))
    }

    /// The next answer, if one comes within so many milliseconds.
    pub fn answer_within(&self, millis: u64) -> Option<Value> {
        self.answers.recv_timeout(Duration::from_millis(millis)).ok()
    }

    pub fn say(&mut self, line: &str) {
        writeln!(self.say.as_mut().unwrap(), "{line}").unwrap();
    }

    /// What the program has written until now, on its output and its errors.
    pub fn wrote(&self) -> String {
        self.wrote.lock().unwrap().clone()
    }

    pub fn wait_for(&self, text: &str) {
        eventually(&format!("it writes {text:?}, not {:?}", self.wrote()), || self.wrote().contains(text));
    }

    /// The process of a program that has started.
    pub fn pid(&self) -> i64 {
        let started = self.answer();
        started["pid"].as_i64().unwrap_or_else(|| panic!("{started}"))
    }

    /// Waits for a program that starts now, and for its end.
    pub fn end(self) -> Ran {
        self.pid();
        self.ended()
    }

    /// Waits for the end of a program that has started.
    pub fn ended(self) -> Ran {
        let ended = self.answer();
        let code = ended["exit"].as_i64().unwrap_or_else(|| panic!("{ended}"));
        Ran { code: code.try_into().unwrap(), out: self.rest(), err: String::new() }
    }

    /// Everything the program wrote, once nobody can write any more.
    fn rest(mut self) -> String {
        drop(self.say.take());
        let _ = self.child.wait();
        eventually("its output ends", || Arc::strong_count(&self.wrote) == 1);
        self.wrote()
    }

    /// The refusal that came instead.
    pub fn refusal(self) -> String {
        let answer = self.answer();
        answer["refused"].as_str().unwrap_or_else(|| panic!("{answer}")).to_owned()
    }
}

impl Drop for Asked {
    /// Whoever asked goes away.
    fn drop(&mut self) {
        // Ending `nsenter` would not end what it started.
        if let Some(mut say) = self.say.take() {
            let _ = writeln!(say, "go away");
        }
        let _ = self.child.wait();
    }
}

pub fn eventually(what: &str, mut is_so: impl FnMut() -> bool) {
    let until = Instant::now() + LIMIT;
    while !is_so() {
        assert!(Instant::now() < until, "{what}: not within {LIMIT:?}");
        std::thread::sleep(Duration::from_millis(10));
    }
}
