//! What an agent's CLI starts as its shell: every command runs as somebody else.

use std::ffi::OsStr;
use std::os::unix::ffi::OsStrExt as _;
use std::os::unix::process::CommandExt as _;
use std::process::{Command, Stdio};

use crate::container::{Container, Start, eventually};

#[test]
#[ignore = "needs root"]
fn an_agents_command_runs_as_the_user_of_its_kind_of_run() {
    let container = Container::workspace();
    let looks = "id -un; pwd; umask; echo $HOME $SHELL $PATH; echo ${ANTHROPIC_API_KEY-none} ${MY_TOKEN-none} $KEPT ${NODE_COMPILE_CACHE-none}; exit 5";
    let env = [("ANTHROPIC_API_KEY", "x"), ("MY_TOKEN", "x"), ("KEPT", "kept")];
    for (cli, service) in [("claude", "work"), ("codex", "quiet"), ("agy", "work"), ("copilot", "quiet"), ("opencode", "work")] {
        let ran = container.agent(cli, service, &["bash", "-c", looks], &env).ended();
        assert_eq!(ran.out, format!("{service}\n/\n0002\n/home/{service} /bin/bash /usr/bin:/bin\nnone none kept none\n"), "{cli}");
        assert_eq!(ran.code, 5);
    }
    // By each of its names, and by its path.
    for shell in ["sh", "zsh", "/opt/board/shim/sh"] {
        assert_eq!(container.agent("claude", "work", &[shell, "-c", "id -un; echo $0"], &[]).ended().out, if shell == "zsh" { "work\n/bin/bash\n" } else { "work\n/bin/sh\n" });
    }
    assert_eq!(container.agent("claude", "work", &["bash", "-c", "kill -TERM $$"], &[]).ended().code, -15);
    // By a CLI whose service has had nothing to start: one that ends clears every process of its user away.
    let ran = container.run("grok", &["/opt/board/shim/bash", "--version"]);
    assert!(ran.out.starts_with("GNU bash") && ran.out.ends_with("(board-sh: commands run as work or quiet)\n"), "{ran:?}");
}

#[test]
#[ignore = "needs root"]
fn no_command_runs_as_the_user_of_a_cli() {
    let container = Container::workspace();
    // The real shells are closed to them, and the others are ours.
    for cli in ["claude", "codex", "grok", "agy", "copilot", "opencode"] {
        let ran = container.run(cli, &["/bin/bash", "-c", "id"]);
        assert!(ran.err.contains("Permission denied"), "{cli}: {ran:?}");
        let ran = container.run(cli, &["/opt/board/shim/bash", "-c", "id"]);
        assert!(ran.code == 126 && ran.err.starts_with(&format!("board-sh: the commands of {cli} run only in a run of the board's chat or a routine")), "{ran:?}");
        let ran = container.run(cli, &["env", "BOARD_RUN_MODE=builder", "/opt/board/shim/bash", "-c", "id"]);
        assert!(ran.code == 126 && ran.err.contains("does not belong to the run"), "{ran:?}");
        assert_eq!(ran.out, "");
    }
    // Everybody else has the real shell.
    assert_eq!(container.run("work", &["/opt/board/shim/bash", "-c", "id -un; echo $SHELL"]).out, "work\n/bin/bash\n");
}

#[test]
#[ignore = "needs root"]
fn what_stands_in_the_place_of_another_program_answers_by_its_name() {
    let container = Container::workspace();
    let ran = container.run("claude", &["env", "PATH=/opt/board/shim:/usr/bin:/bin", "git", "status"]);
    assert!(ran.code == 128 && ran.err.starts_with("fatal: not a git repository"), "{ran:?}");
    let ran = container.run("work", &["/bin/bash", "-c", "exec -a opencode /opt/board/bin/tilee-workspace auth login"]);
    assert!(ran.code == 127 && ran.err.contains("this image has no OpenCode"), "{ran:?}");
}

#[test]
#[ignore = "needs root"]
fn a_command_takes_any_bytes_and_a_cli_s_signals() {
    let container = Container::workspace();
    let mut command = container.command("work", &["/opt/board/shim/bash", "-c", "printf %s \"$1\"", "bash"]);
    command.arg(OsStr::from_bytes(b"a\xffb"));
    assert_eq!(command.output().unwrap().stdout, b"a\xffb");
    // The same through the service.
    let script = "printf 'a\\377b' > /tmp/name; exec /opt/board/shim/bash -c 'printf %s \"$1\"; echo; trap \"echo heard; exit 3\" TERM; echo ready; while :; do sleep 0.05; done' bash \"$(cat /tmp/name)\"";
    // The CLI's own user has no shell to say it with: `grok` has /bin/sh.
    let mut asked = container.agent("grok", "work", &["/bin/sh", "-c", script], &[]);
    asked.wait_for("ready");
    assert!(asked.wrote().starts_with("a\u{fffd}b\n"), "{}", asked.wrote());
    asked.say(r#"{"signal": "SIGTERM"}"#);
    let ran = asked.ended();
    assert!(ran.code == 3 && ran.out.ends_with("heard\n"), "{ran:?}");
}

#[test]
#[ignore = "needs root"]
fn a_command_gets_the_open_files_of_the_cli_but_no_way_back_to_it() {
    let container = Container::workspace();
    // Its own memory and folder in /proc, a file, a connection to somebody, and a pair as Grok makes it.
    let script = "import os, socket, sys\n\
                  def at(number, file): os.dup2(file, number); os.set_inheritable(number, True)\n\
                  a, b = socket.socketpair()\n\
                  server = socket.socket(socket.AF_UNIX); server.bind('\\0of-the-cli'); server.listen()\n\
                  way = socket.socket(socket.AF_UNIX); way.connect('\\0of-the-cli')\n\
                  at(20, os.open('/etc/passwd', os.O_RDONLY)); at(21, os.open('/proc/self/environ', os.O_RDONLY)); at(22, os.open('/proc/self', os.O_RDONLY))\n\
                  at(23, way.fileno()); at(24, a.fileno()); at(3, b.fileno()); at(4, way.fileno())\n\
                  os.execvp('bash', ['bash', '-c', 'for n in /proc/$$/fd/*; do [ -e $n ] && echo -n \"${n##*/} \"; done; head -c 4 <&20'])";
    let looks = |cli: &str| container.agent(cli, "work", &["/usr/bin/python3", "-c", script], &[]).ended().out;
    assert_eq!(looks("claude"), "0 1 2 20 root");
    assert_eq!(looks("grok"), "0 1 2 20 3 root");
}

#[test]
#[ignore = "needs root"]
fn codex_gets_its_environment_from_the_service_once_its_run_is_named() {
    let container = Container::workspace();
    let bridge = ["/opt/board/runner/exec/board-codex-env"];
    // It waits for the name of its run.
    let mut asked = container.command("codex", &["env", "BOARD_RUN_MODE=assistant", "/opt/board/runner/exec/board-codex-env"]);
    let started = asked.stdout(Stdio::piped()).spawn().unwrap();
    container.wait_for("exec.refused service=quiet uid=1003");
    let pid: i64 = container.sh("pgrep -x board-codex-env").trim().parse().unwrap();
    container.control("quiet", serde_json::json!({ "control": "roots", "pids": [pid] }));
    assert_eq!(String::from_utf8(started.wait_with_output().unwrap().stdout).unwrap(), "quiet exec-server --listen stdio\nheard \n");

    let ran = container.run("claude", &["env", "BOARD_RUN_MODE=builder", bridge[0]]);
    assert_eq!((ran.code, &*ran.err), (126, "board-codex-env: only the user of Codex may start its environment, not claude.\n"));
    let ran = container.run("codex", &bridge);
    assert!(ran.code == 126 && ran.err.contains("which this is not"), "{ran:?}");

    // As Codex starts it.
    assert_eq!(container.agent("codex", "work", &bridge, &[]).ended().out, "work exec-server --listen stdio\nheard \n");
    assert_eq!(container.control("work", serde_json::json!({ "control": "bridged" })), serde_json::json!({ "bridged": 1 }));
}

#[test]
#[ignore = "needs root"]
fn nobody_is_asked_who_took_the_place_of_a_service() {
    let container = Container::workspace();
    container.sh("mv /run/board/work/exec.sock /run/board/work/old.sock && chmod 0777 /run/board/work");
    let listen =
        "import socket, time; s = socket.socket(socket.AF_UNIX); s.bind('/run/board/work/exec.sock'); s.listen(); print('there', flush=True); s.accept(); time.sleep(1000)";
    let mut false_one = container.command("claude", &["python3", "-c", listen]);
    let _child = Reaped(false_one.spawn().unwrap());
    eventually("it listens", || container.sh("ls /run/board/work").contains("exec.sock"));
    container.sh("chmod 0666 /run/board/work/exec.sock");
    let ran = container.run("codex", &["env", "BOARD_RUN_MODE=builder", "/opt/board/shim/bash", "-c", "id"]);
    assert_eq!(ran.code, 125);
    assert!(ran.err.contains("was not set up by the start program (it belongs to uid 1002)"), "{ran:?}");
    // And one that is gone is no reason to run it here.
    container.sh("rm /run/board/work/exec.sock");
    let ran = container.run("codex", &["env", "BOARD_RUN_MODE=builder", "/opt/board/shim/bash", "-c", "id"]);
    assert_eq!((ran.code, &*ran.err), (125, "board-sh: the command was not run as work: the work service cannot be reached (ENOENT)\n"));
}

struct Reaped(std::process::Child);

impl Drop for Reaped {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
#[ignore = "needs root"]
fn bin_board_reaches_the_runner_and_the_runner_sees_who_it_is() {
    use std::io::Write as _;
    let container = Start::default().container();
    let pipe = |who: &str, socket: &str| {
        let mut child =
            container.command(who, &["/opt/board/bin/tilee-workspace", "board-pipe", socket]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        let _ = child.stdin.take().unwrap().write_all(b"hello");
        let output = child.wait_with_output().unwrap();
        (output.status.code().unwrap(), String::from_utf8(output.stdout).unwrap(), String::from_utf8(output.stderr).unwrap())
    };
    for (who, uid) in [("work", 1006), ("quiet", 1007), ("claude", 1002), ("script", 1008), ("project1", 1201), ("home1", 1401)] {
        assert_eq!(pipe(who, "/run/board/runner/board.sock"), (0, format!("{uid} says hello"), String::new()), "{who}");
    }
    for who in ["intake", "browser", "action1"] {
        let (code, _, err) = pipe(who, "/run/board/runner/board.sock");
        assert!(code == 3 && err.starts_with("board-pipe: "), "{who}: {code} {err}");
    }
}

#[test]
fn bin_board_reads_an_answer_that_comes_before_it_has_said_everything() {
    use std::io::{Read as _, Write as _};
    let folder = tempfile::tempdir().unwrap();
    let socket = folder.path().join("board.sock");
    let runner = std::os::unix::net::UnixListener::bind(&socket).unwrap();
    let mut pipe = Command::new(env!("CARGO_BIN_EXE_tilee-workspace"));
    let mut pipe = pipe.arg0("board-pipe").arg(&socket).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    let (mut stream, _) = runner.accept().unwrap();
    stream.write_all(b"no").unwrap();
    drop(stream);
    let mut answer = String::new();
    pipe.stdout.take().unwrap().read_to_string(&mut answer).unwrap();
    assert_eq!(answer, "no");
    pipe.stdin.take().unwrap().write_all(&[0; 1 << 20]).unwrap();
    assert_eq!(pipe.wait().unwrap().code(), Some(0));
}
