//! What runs fenced: a project's command and a tile's own reader of a file.

use serde_json::{Value, json};

use crate::container::{Container, Start, eventually};

/// A script that says what it meets, and does what its first argument says.
const PROBE: &str = r#"
import json, os, resource, signal, socket, subprocess, sys, time
def tried(what, *args):
    try:
        got = what(*args)
        return got if isinstance(got, (str, list)) else 'yes'
    except OSError as error:
        return type(error).__name__
def read(path):
    with open(path) as file:
        return file.read()
def write(path):
    with open(path, 'w') as file:
        file.write('x')
def connect(path):
    socket.socket(socket.AF_UNIX).connect(path)
what, *rest = sys.argv[1:] or ['look']
if what == 'look':
    limits = [resource.getrlimit(getattr(resource, 'RLIMIT_' + name)) for name in ('CPU', 'FSIZE', 'NOFILE', 'DATA', 'NPROC', 'CORE')]
    open_files = [fd for fd in range(1024) if tried(os.fstat, fd) == 'yes']
    print(json.dumps({'uid': os.getuid(), 'groups': os.getgroups(), 'args': rest, 'env': dict(os.environ), 'cwd': os.getcwd(), 'left': os.listdir(),
        'umask': os.umask(0o77), 'limits': limits, 'files': open_files, 'leads': os.getsid(0) == os.getpid(), 'input': sys.stdin.read()}))
    tried(write, 'left-behind')
    tried(write, '/tmp/left-behind')
elif what == 'reach':
    print(json.dumps({way: tried(globals()[way.split(' ')[0]] if way[0] in 'rwc' else os.listdir, way.split(' ')[1]) for way in rest}))
elif what == 'stay':
    subprocess.Popen(['/bin/sleep', '600'], start_new_session=True)
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    print('still here', flush=True)
    time.sleep(600)
elif what == 'leave':
    subprocess.Popen(['/bin/sleep', '600'], start_new_session=True)
    print('left', flush=True)
    sys.exit(7)
elif what == 'much':
    sys.stdout.write('x' * int(rest[0]))
    sys.stderr.write('y' * 9000 + 'end')
elif what == 'fall':
    print('\x1b[31mred\x1b[0m\u202e', flush=True)
    os.kill(os.getpid(), signal.SIGSEGV)
"#;

fn put(container: &Container, path: &str, text: &str, owner: &str, mode: &str) {
    container.sh(&format!("mkdir -p $(dirname {path}); cat > {path} <<'END'\n{text}\nEND\nchown {owner} {path}; chmod {mode} {path}"));
}

fn with_project() -> Container {
    let container = Container::workspace();
    let bin = "/var/lib/board/projects/project1/env/bin";
    put(&container, &format!("{bin}/probe"), PROBE, "project1:project1", "755");
    container.sh(&format!("ln -s /usr/bin/python3 {bin}/python; ln -s probe {bin}/link; cp {bin}/probe {bin}/anothers; chown -R -h project1:project-read1 /var/lib/board/projects/project1/env; chown work {bin}/anothers"));
    container
}

fn command(container: &Container, args: &[&str], seconds: u64) -> Value {
    container.helper("projcmd1", "board-command", &json!({ "program": "probe", "args": args, "env": { "A": "b", "HOME": "/nowhere" }, "timeout_s": seconds }))
}

#[test]
#[ignore = "needs root"]
fn a_projects_command_gets_what_it_is_given_and_leaves_nothing() {
    let container = with_project();
    for _ in 0..2 {
        let done = command(&container, &["look", "one", "two words"], 20);
        assert_eq!(
            (&done["ok"], &done["exit"], &done["signal"], &done["timedOut"], &done["cut"], &done["left"]),
            (&json!(true), &json!(0), &Value::Null, &json!(false), &json!(false), &json!(0)),
            "{done}"
        );
        let met: Value = serde_json::from_str(done["stdout"].as_str().unwrap()).unwrap();
        let run = "/var/lib/board/project-runs/projcmd1";
        assert_eq!(met["env"].as_object().unwrap().iter().filter(|(name, _)| *name != "LC_CTYPE").count(), 5, "{met}");
        assert_eq!(met["env"]["A"], "b");
        assert_eq!((&met["env"]["HOME"], &met["env"]["TMPDIR"], &met["env"]["USER"], &met["cwd"]), (&json!(run), &json!(run), &json!("projcmd1"), &json!(run)));
        assert_eq!((&met["uid"], &met["args"], &met["left"], &met["input"]), (&json!(1221), &json!(["one", "two words"]), &json!([]), &json!("")));
        assert_eq!((&met["umask"], &met["files"], &met["leads"]), (&json!(0o77), &json!([0, 1, 2]), &json!(true)));
        let mib = 1024 * 1024;
        assert_eq!(met["limits"], json!([[20, 21], [64 * mib, 64 * mib], [256, 256], [1024 * mib, 1024 * mib], [64, 64], [0, 0]]));
    }
    assert_eq!(container.sh("ls -A /var/lib/board/project-runs/projcmd1; find /tmp -user projcmd1"), "");
}

#[test]
#[ignore = "needs root"]
fn a_projects_command_ends_with_its_time_and_takes_everything_with_it() {
    let container = with_project();
    let done = command(&container, &["stay"], 1);
    assert_eq!((&done["exit"], &done["signal"], &done["timedOut"], &done["stdout"]), (&Value::Null, &json!("SIGKILL"), &json!(true), &json!("still here\n")), "{done}");
    assert!((1000..3000).contains(&done["ms"].as_u64().unwrap()), "{done}");
    let done = command(&container, &["leave"], 20);
    assert_eq!((&done["exit"], &done["timedOut"], &done["stdout"], &done["left"]), (&json!(7), &json!(false), &json!("left\n"), &json!(0)), "{done}");
    assert!(done["ms"].as_u64().unwrap() < 2000, "{done}");
    let done = command(&container, &["fall"], 20);
    assert_eq!((&done["exit"], &done["signal"], &done["stdout"]), (&Value::Null, &json!("SIGSEGV"), &json!("red\n")), "{done}");
    let done = command(&container, &["much", "262145"], 20);
    assert_eq!((&done["exit"], &done["cut"], done["stdout"].as_str().unwrap().len()), (&json!(0), &json!(true), 256 * 1024));
    let errors = done["stderrTail"].as_str().unwrap();
    assert_eq!((errors.len(), &errors[errors.len() - 4..]), (8 * 1024, "yend"));
    eventually("nothing is left", || container.processes_of("projcmd1").is_empty());
}

#[test]
#[ignore = "needs root"]
fn only_a_program_of_the_projects_environment_is_a_command() {
    let container = with_project();
    let asks = |request: Value| {
        let answer = container.helper("projcmd1", "board-command", &request);
        assert_eq!(answer["ok"], false, "{answer}");
        answer["code"].as_str().unwrap().to_owned()
    };
    for program in ["link", "anothers", "none"] {
        assert_eq!(asks(json!({ "program": program, "timeout_s": 5 })), "no_program", "{program}");
    }
    let bad = [
        json!({ "program": "../bin/probe", "timeout_s": 5 }),
        json!({ "program": "probe", "timeout_s": 61 }),
        json!({ "program": "probe", "timeout_s": 5, "env": { "LD_PRELOAD": "/x" } }),
        json!({ "program": "probe", "timeout_s": "5" }),
        json!([]),
    ];
    for request in bad {
        assert_eq!(asks(request.clone()), "bad_request", "{request}");
    }
    assert_eq!(asks(json!({ "program": "probe", "timeout_s": 5, "args": ["x".repeat(1025)] })), "bad_arguments");
    container.sh("chown work /var/lib/board/projects/project1/env/bin");
    assert_eq!(asks(json!({ "program": "probe", "timeout_s": 5 })), "bad_slot");
    // Its service starts nothing else, and nobody but the runner may ask it.
    let other = container.ask("runner", "projcmd1", &crate::container::program(&["/bin/sh", "-c", "id"])).refusal();
    assert!(other.contains("/bin/sh"), "{other}");
}

const UPLOADS: &str = "/files/uploads/2027-01-02";

/// A workspace with a tile that reads files, and with what its reader must not reach.
fn with_reader() -> Container {
    let before = "su -s /bin/sh work -c 'mkdir -p /workspace/widgets/roster /workspace/widgets/other /workspace/.board/venvs/roster /files/uploads/2027-01-02'\n";
    let container = Start { before, ..Start::default() }.container();
    put(&container, "/workspace/widgets/roster/read.py", &format!("#!/usr/bin/python3\n{PROBE}"), "work:work", "775");
    put(&container, "/workspace/widgets/other/widget.json", "another tile's", "work:work", "664");
    put(&container, "/workspace/.board/venvs/roster/pyvenv.cfg", "home = /usr/bin", "work:work", "664");
    put(&container, &format!("{UPLOADS}/plan.csv"), "the file", "work:files", "664");
    put(&container, &format!("{UPLOADS}/other.csv"), "another file", "work:files", "664");
    container.sh(&format!("ln -s plan.csv {UPLOADS}/link.csv; mkfifo {UPLOADS}/pipe; ln -s 2027-01-02 /files/uploads/way; truncate -s 26M {UPLOADS}/large"));
    container
}

fn reads(container: &Container, script: &str, file: &str, args: &[&str]) -> Value {
    let request = json!({ "widget": "roster", "script": script, "args": args, "file": file, "input": { "data": { "days": [] } }, "timeout_s": 20,
        "env": { "PATH": "/usr/bin:/bin", "BOARD_LANGUAGE": "de", "SECRET": "x" } });
    container.helper("intake", "board-intake", &request)
}

#[test]
#[ignore = "needs root"]
fn a_tiles_reader_reaches_its_folder_and_the_one_file_alone() {
    let container = with_reader();
    // Its user may read there, but for the fence. Asked first: once a reader is done, all that runs as this user is ended.
    assert_eq!(container.run("intake", &["cat", &format!("{UPLOADS}/other.csv"), "/workspace/widgets/other/widget.json"]).code, 0);
    let file = &format!("{UPLOADS}/plan.csv");
    let done = reads(&container, "read.py", file, &["look"]);
    let met: Value = serde_json::from_str(done["stdout"].as_str().unwrap_or_else(|| panic!("{done}"))).unwrap();
    assert_eq!(serde_json::from_str::<Value>(met["input"].as_str().unwrap()).unwrap(), json!({ "data": { "days": [] }, "file": file }));
    assert_eq!((&met["uid"], &met["env"]["BOARD_LANGUAGE"], &met["env"]["SECRET"], &met["files"]), (&json!(1015), &json!("de"), &Value::Null, &json!([0, 1, 2])));

    let open = [&format!("read {file}"), "read /workspace/.board/venvs/roster/pyvenv.cfg", "read /etc/passwd", "write /dev/null", "write /var/lib/board/intake-run/x"];
    let closed = [
        &format!("read {UPLOADS}/other.csv"),
        &format!("write {file}"),
        &format!("list {UPLOADS}"),
        "read /workspace/widgets/other/widget.json",
        "write /workspace/widgets/roster/read.py",
        "write /workspace/widgets/roster/new",
        "read /etc/hostname",
        "read /proc/self/environ",
        "list /home",
        "list /",
        "write /tmp/x",
        "write /dev/shm/x",
        "connect /run/board/runner/board.sock",
    ];
    let done = reads(&container, "read.py", file, &[&["reach"][..], &open, &closed].concat());
    let met: Value = serde_json::from_str(done["stdout"].as_str().unwrap_or_else(|| panic!("{done}"))).unwrap();
    for way in open {
        assert!(met[way] != "PermissionError" && met[way].is_string(), "{way}: {met}");
    }
    for way in closed {
        assert_eq!(met[way], "PermissionError", "{way}: {met}");
    }
    assert_eq!(met[format!("read {file}")], "the file\n");
}

#[test]
#[ignore = "needs root"]
fn what_is_no_file_of_the_file_space_or_no_script_of_the_tile_is_not_read() {
    let container = with_reader();
    let file = &format!("{UPLOADS}/plan.csv");
    let code = |script: &str, file: &str| reads(&container, script, file, &["look"])["code"].clone();
    for (name, wanted) in
        [("link.csv", "link"), ("pipe", "no_file"), ("none.csv", "no_file"), ("large", "too_large"), ("../2027-01-02/plan.csv", "bad_request"), ("", "bad_request")]
    {
        assert_eq!(code("read.py", &format!("{UPLOADS}/{name}")), wanted, "{name}");
    }
    assert_eq!(code("read.py", "/files/uploads/way/plan.csv"), "link");
    assert_eq!(code("read.py", "/files/uploads"), "no_file");
    assert_eq!(code("read.py", "/etc/passwd"), "bad_request");
    container.sh("cd /workspace/widgets/roster; ln -s read.py link.py; mkdir folder; printf '#!/nowhere\\n' > lost.py; chmod 755 lost.py; echo > plain; ln -s ../other away; touch ../other/x.py");
    for (script, wanted) in [
        ("link.py", "link"),
        ("away/x.py", "link"),
        ("none.py", "no_file"),
        ("folder", "no_program"),
        ("lost.py", "no_program"),
        ("plain", "no_program"),
        ("../other/x.py", "bad_request"),
    ] {
        assert_eq!(code(script, file), wanted, "{script}");
    }
    let refusal = reads(&container, "lost.py", file, &[])["error"].as_str().unwrap().to_owned();
    assert_eq!(refusal, "lost.py could not be started (ENOENT: No such file or directory)");
    // What it leaves goes, whoever asks next; what it prints is cut at 1 MB.
    assert_eq!(reads(&container, "read.py", file, &["much", "1048577"])["cut"], true);
    assert_eq!(container.sh("ls -A /var/lib/board/intake-run"), "");
}
