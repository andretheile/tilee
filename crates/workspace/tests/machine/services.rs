//! Who may have what started, as whom, and what is left of it.

use serde_json::{Value, json};

use crate::container::{Asked, Container, eventually, program};

fn sh(script: &str) -> Value {
    program(&["/bin/sh", "-c", script])
}

#[test]
#[ignore = "needs root"]
fn a_program_runs_as_the_user_of_the_service_and_has_nothing_of_anybody_else() {
    let container = Container::workspace();
    let mut request = sh(
        "id -un; id -G; umask; pwd; env | sort; grep -E '^(Uid|Gid|CapEff|CapPrm|NoNewPrivs)' /proc/self/status | tr '\\t' ' '; ls -m /proc/$$/fd; ps -o ppid= $$ >/dev/null; [ $(ps -o sid= $$) = $$ ] && echo leader",
    );
    request["cwd"] = "/files".into();
    request["env"] = json!({ "PATH": "/usr/bin:/bin", "HOME": "/root", "USER": "root", "BOARD_TOKEN": "x", "ANTHROPIC_API_KEY": "x", "TILE": "a=b \u{fc}" });
    let ran = container.ask("runner", "script", &request).end();
    let expected = [
        "script\n1008 1104 1105 1106 1117 1119\n0002\n/files\n",
        "HOME=/home/script\nLOGNAME=script\nPATH=/usr/bin:/bin\nPWD=/files\nPYTHONNOUSERSITE=1\nTILE=a=b \u{fc}\nTMPDIR=/home/script/tmp\nUSER=script\n",
        "Uid: 1008 1008 1008 1008\nGid: 1008 1008 1008 1008\nCapPrm: 0000000000000000\nCapEff: 0000000000000000\nNoNewPrivs: 1\n",
        // Listed without a pipe: the shell has one open itself until it has started both its ends.
        "0, 1, 2\nleader\n",
    ];
    assert_eq!(ran.out, expected.concat());
    assert_eq!(ran.code, 0);

    // A CLI keeps the login of its own vendor, and its compiled code where only it can write.
    request = program(&["/usr/bin/env"]);
    request["env"] = json!({ "ANTHROPIC_API_KEY": "mine", "OPENAI_API_KEY": "another's" });
    let out = container.ask("runner", "claude", &request).end().out;
    assert!(out.contains("ANTHROPIC_API_KEY=mine\n") && out.contains("NODE_COMPILE_CACHE=/home/claude/.cache/node-compile-cache\n") && !out.contains("OPENAI"), "{out}");
}

#[test]
#[ignore = "needs root"]
fn whoever_asked_hears_how_a_program_ended_or_why_it_did_not_start() {
    let container = Container::workspace();
    assert_eq!(container.script("script", "exit 7").code, 7);
    assert_eq!(container.script("script", "kill -KILL $$").code, -9);

    let fails = |request: &Value| {
        let answer = container.ask("runner", "script", request).answer();
        (answer["error"].as_str().unwrap_or_default().to_owned(), answer["message"].as_str().unwrap_or_default().to_owned())
    };
    assert_eq!(fails(&program(&["/nowhere/program"])).0, "ENOENT");
    assert_eq!(fails(&program(&["/etc/passwd"])).0, "EACCES");
    let mut elsewhere = sh("true");
    elsewhere["cwd"] = "/home/runner".into();
    let (code, message) = fails(&elsewhere);
    assert!(code == "EACCES" && message.starts_with("chdir: "), "{code} {message}");
    // Nothing of the failed ones is left, and the next one runs.
    assert_eq!(container.script("script", "echo here").out, "here\n");
    eventually("nothing is left", || container.processes_of("script").is_empty());
}

#[test]
#[ignore = "needs root"]
fn a_program_gets_its_files_under_their_numbers() {
    let container = Container::workspace();
    // Without a pipe behind the list, which would be another file of the shell for a moment.
    let mut request = sh("ls /proc/$$/fd; echo seven >&7; echo two >&200");
    request["argv"][0] = "/bin/bash".into();
    request["fds"] = json!([0, 7, 200, 1]);
    // Without a file for its errors it has none of somebody else's there.
    let ran = container.ask_with("runner", "script", 4, &format!("{request}\n")).end();
    assert_eq!(ran.out, "0\n1\n2\n200\n7\nseven\ntwo\n");

    // As many as fit in one request.
    request["argv"][2] = "ls /proc/$$/fd; echo listed".into();
    request["fds"] = (0..250).collect::<Vec<_>>().into();
    assert_eq!(container.ask_with("runner", "script", 250, &format!("{request}\n")).end().out.lines().count(), 251);
}

#[test]
#[ignore = "needs root"]
fn whatever_a_program_started_ends_with_it() {
    let container = Container::workspace();
    let detaches = "setsid sleep 1000 & (setsid sh -c 'trap \"\" TERM HUP; sleep 1001 & sleep 1002' &) ; ";
    // For a user that is not cleared after every program too.
    for user in ["script", "project1"] {
        assert_eq!(container.script(user, &format!("{detaches} sleep 0.1; echo done")).out, "done\n");
        assert_eq!(container.left_by_programs(user), [""; 0]);
        // And with whoever asked for it.
        let asked = container.ask("runner", user, &sh(&format!("{detaches} echo runs; wait; sleep 1003")));
        asked.wait_for("runs");
        eventually("they run", || container.processes_of(user).iter().filter(|line| line.starts_with("sleep")).count() == 3);
        drop(asked);
        eventually("they end", || container.processes_of(user).is_empty());
    }
}

#[test]
#[ignore = "needs root"]
fn signals_go_to_everything_that_a_program_started() {
    let container = Container::workspace();
    let mut asked = container.ask(
        "runner",
        "project1",
        &sh("setsid sh -c 'trap \"echo child; exit\" USR1; echo ready; while :; do sleep 0.05; done' & trap 'echo parent; wait; exit 3' USR1; while :; do sleep 0.05; done"),
    );
    asked.pid();
    asked.wait_for("ready");
    asked.say(r#"{"signal": "SIGNOTHING"}"#);
    asked.say("no line of ours");
    asked.say(r#"{"signal": "SIGUSR1"}"#);
    let ran = asked.ended();
    assert!(ran.code == 3 && ran.out.contains("parent") && ran.out.contains("child"), "{ran:?}");
}

#[test]
#[ignore = "needs root"]
fn a_service_refuses_who_and_what_it_does_not_know() {
    let container = Container::workspace();
    // The folder of a socket keeps everybody out who may not ask.
    for (who, service) in [("quiet", "work"), ("work", "script"), ("claude", "codex"), ("script", "runner-of-nobody"), ("project1", "project2"), ("db", "script")] {
        assert!(container.ask(who, service, &sh("id")).answer().as_str().is_some_and(|said| said.starts_with("no way")), "{who} asks {service}");
    }
    let refusal = |who, service, request: &Value| container.ask(who, service, request).refusal();
    // And who gets there still is somebody.
    container.sh("chmod 0755 /run/board/script && chmod 0666 /run/board/script/exec.sock");
    assert_eq!(refusal("quiet", "script", &sh("id")), "uid 1007 may not ask the script service");
    assert_eq!(refusal("root", "script", &sh("id")), "uid 0 may not ask the script service");

    // The runner has as `work` only git and its own helpers started, and as `quiet` the board's command and what tidies up.
    assert_eq!(refusal("runner", "quiet", &sh("id")), "uid 1001 may start only /workspace/bin/board, /opt/board/runner/exec/board-tidy as quiet, not /bin/sh");
    assert!(refusal("runner", "quiet", &program(&["/workspace/bin/../bin/board"])).ends_with("not /workspace/bin/../bin/board"));
    assert!(refusal("runner", "work", &sh("id")).starts_with("uid 1001 may start only /usr/bin/git, "));
    assert!(refusal("runner", "work", &program(&["git", "--version"])).ends_with("not git"));
    assert!(container.ask("runner", "work", &program(&["/usr/bin/git", "--version"])).end().out.starts_with("git version"));

    for (files, request, problem) in [
        (3, "no JSON".to_owned(), "neither a program to start nor anything else"),
        (3, r#"{"argv": ["/bin/true"]}"#.to_owned(), "neither a program to start nor anything else"),
        (3, r#"{"argv": "/bin/true", "cwd": "/"}"#.to_owned(), "neither a program to start nor anything else"),
        (3, r#"{"argv": [], "cwd": "/"}"#.to_owned(), "a program has a name"),
        (3, r#"{"argv": ["/bin/echo", "a\u0000b"], "cwd": "/"}"#.to_owned(), "no zero byte"),
        (3, r#"{"argv": ["/bin/true"], "cwd": "/", "env": {"A=B": "c"}}"#.to_owned(), "no zero byte"),
        (3, r#"{"argv": ["/bin/true"], "cwd": "tmp"}"#.to_owned(), "absolute path"),
        (2, sh("true").to_string(), "one file for each number"),
        (3, r#"{"argv": ["/bin/true"], "cwd": "/", "fds": [0, 1, 1]}"#.to_owned(), "different numbers"),
        (3, r#"{"argv": ["/bin/true"], "cwd": "/", "fds": [0, 1, 1024]}"#.to_owned(), "different numbers"),
        (3, r#"{"control": "roots", "pids": [1]}"#.to_owned(), "may not ask the script service for this"),
        (3, r#"{"control": "everything"}"#.to_owned(), "neither a program to start nor anything else"),
        (3, format!(r#"{{"argv": ["/bin/true", "{}"], "cwd": "/"}}"#, "x".repeat(100)), ""),
    ] {
        let answer = container.ask_with("runner", "script", files, &format!("{request}\n")).answer();
        assert!(answer["refused"].as_str().is_some_and(|refused| refused.contains(problem)) || problem.is_empty() && answer["pid"].is_i64(), "{request}: {answer}");
    }
    assert!(container.log().contains(r#"exec.refused service=script uid=1007 reason="uid 1007 may not ask the script service""#), "{}", container.log());
}

#[test]
#[ignore = "needs root"]
fn nobody_keeps_a_service_from_the_others_by_saying_nothing() {
    let container = Container::workspace();
    // Requests that never end, as many as one user may have on their way, and one more.
    let silent: Vec<Asked> = (0..65).map(|_| container.ask_with("runner", "script", 0, r#"{"argv": ["#)).collect();
    eventually("the last one is refused", || silent.iter().any(|_| container.log().contains("asks the script service for too much at once")));
    // A silent agent has no part in the runner's, and the service of another user none in this one's.
    assert_eq!(container.script("project1", "echo runs").out, "runs\n");
    drop(silent);
    eventually("the service goes on", || container.ask("runner", "script", &sh("exit 5")).answer()["pid"].is_i64());
}

#[test]
#[ignore = "needs root"]
fn an_agent_hands_a_command_over_only_from_the_run_that_the_runner_named() {
    let container = Container::workspace();
    let answer = container.ask("claude", "work", &sh("id")).answer();
    assert_eq!(answer, json!({ "refused": "the asking process does not belong to the run whose commands work runs", "reason": "not-in-run" }));
    // Only the runner names a run, and only for the users that run commands.
    let named = container.ask_with("claude", "work", 0, "{\"control\": \"roots\", \"pids\": [1]}\n").refusal();
    assert_eq!(named, "uid 1002 may not ask the work service for this");

    // The first process is everybody's ancestor, and names no run.
    assert_eq!(container.control("work", json!({ "control": "roots", "pids": [1, 0, -1] })), json!({ "roots": 0 }));
    assert_eq!(container.ask("claude", "work", &sh("id")).answer()["reason"], "not-in-run");

    let ask = ["/opt/board/bin/stand-in", "ask", "work", "3", &format!("{}\n", sh("id -un")), ""];
    let ran = container.agent("claude", "work", &ask, &[]).ended();
    assert!(ran.out.contains("\"pid\"") && ran.out.contains("\"exit\":0") && ran.out.contains("work\n"), "{ran:?}");
    // The run is over once the runner says so.
    assert_eq!(container.control("work", json!({ "control": "roots", "pids": [] })), json!({ "roots": 0 }));
    // By another CLI: the service of the first one is clearing away what its program left.
    assert_eq!(container.ask("codex", "work", &sh("id")).answer()["reason"], "not-in-run");
}

#[test]
#[ignore = "needs root"]
fn an_end_reaches_every_process_of_the_user_and_what_is_about_to_start() {
    let container = Container::workspace();
    let asked = container.ask("runner", "project1", &sh("setsid sleep 1000 & echo runs; sleep 1000"));
    asked.wait_for("runs");
    assert_eq!(container.control("project1", json!({ "control": "end-all" })), json!({ "ended": 3, "left": 0 }));
    assert_eq!(container.left_by_programs("project1"), [""; 0]);
    assert_eq!(asked.end().code, -9);

    // Ends in the middle of many starts: each start is over or was refused, and nothing is left.
    let starts: Vec<Asked> = (0..30)
        .map(|n| {
            if n % 5 == 4 {
                container.control("project1", json!({ "control": "end-all" }));
            }
            container.ask("runner", "project1", &sh("sleep 1000"))
        })
        .collect();
    assert_eq!(container.control("project1", json!({ "control": "end-all" }))["left"], 0);
    // Each was ended, or cancelled before it was there, or was asked for after the last end.
    starts.iter().for_each(|start| {
        let answer = start.answer();
        if answer["error"] != "ECANCELED" {
            assert!(answer["pid"].is_i64(), "{answer}");
            assert!(start.answer_within(200).is_none_or(|ended| ended["exit"] == -9));
        }
    });
    drop(starts);
    eventually("nothing is left", || container.processes_of("project1").is_empty());
}

#[test]
#[ignore = "needs root"]
fn the_programs_of_a_user_do_not_reach_its_service_or_what_holds_them() {
    let container = Container::workspace();
    let service = || container.sh("pgrep -of '[s]erve script'").trim().to_owned();
    let pid = service();
    // By name, by number, and everything at once.
    let script = format!(
        "kill -9 {pid} && echo reached; for of in environ mem fd/0 maps; do cat /proc/{pid}/$of >/dev/null 2>&1 && echo read $of; done; holder=$(ps -o ppid= $$ | tr -d ' '); \
         kill -9 $holder && echo reached; kill -STOP $holder && echo stopped; trap '' TERM; kill -9 -1; echo still here; exit 4"
    );
    let ran = container.script("script", &script);
    assert!(!ran.out.contains("reached") && !ran.out.contains("read ") && !ran.out.contains("stopped") && ran.out.contains("still here"), "{ran:?}");
    assert_eq!(ran.code, 4);
    assert_eq!(service(), pid);
    assert_eq!(container.script("script", "echo again").out, "again\n");
}

#[test]
#[ignore = "needs root"]
fn a_run_of_a_script_starts_with_nothing_of_the_one_before() {
    let container = Container::workspace();
    let leaves = "mkdir -p ~/.config/deep/er && echo x > ~/.gitconfig && echo x > ~/.config/deep/er/file && chmod 0 ~/.config/deep && ln -s /etc ~/link \
                  && for folder in /tmp /var/tmp /dev/shm; do mkdir -p $folder/of-a-tile && echo x > $folder/of-a-tile/file; done; echo x > $TMPDIR/file; chmod 0 ~; echo left";
    assert_eq!(container.script("script", leaves).out, "left\n");
    let looks = "ls -A ~; ls -A $TMPDIR; ls -A /tmp /var/tmp /dev/shm | grep of-a-tile; stat -c %a ~ $TMPDIR";
    assert_eq!(container.script("script", looks).out, "tmp\n700\n700\n");
    assert!(container.sh("ls /etc/passwd").contains("passwd"));

    // Two that run at the same time keep what they have.
    let first = container.ask("runner", "script", &sh("echo mine > ~/mine; echo wrote; sleep 0.5; cat ~/mine"));
    first.wait_for("wrote");
    assert_eq!(container.script("script", "cat ~/mine").out, "mine\n");
    assert_eq!(first.end().out, "wrote\nmine\n");
    // What is somebody else's stays, and is no reason not to start.
    container.sh("mkdir /tmp/others && chmod 0777 /tmp/others");
    assert_eq!(container.script("job", "touch /tmp/others/mine; ls -A ~").out, "tmp\n");
    container.sh("test -e /tmp/others/mine");
    // A project keeps what it has.
    container.script("project1", "mkdir ~ && echo kept > ~/file");
    assert_eq!(container.script("project1", "cat ~/file").out, "kept\n");
}

#[test]
#[ignore = "needs root"]
fn no_run_starts_in_a_home_that_cannot_be_emptied() {
    let container = Container::workspace();
    // An empty folder of somebody else's goes with the one it is in. One that holds something does not.
    container.sh("mkdir -p /home/script/open/in && chown script:script /home/script/open");
    assert_eq!(container.script("script", "ls -A ~").out, "tmp\n");
    container.sh("mkdir -p /home/script/closed/in && touch /home/script/closed/in/file && chown script:script /home/script/closed");
    let refusal = container.ask("runner", "script", &sh("id")).refusal();
    assert!(refusal.starts_with("the script service did not start the run: what the last run left in its home could not be removed (/home/script/closed"), "{refusal}");
    container.sh("rm -r /home/script/closed");
    assert_eq!(container.script("script", "id -un").out, "script\n");
}

#[test]
#[ignore = "needs root"]
fn whoever_left_something_in_a_folder_of_the_runs_removes_it_and_nobody_else() {
    let container = Container::workspace();
    let tidy = |user, folder: &str| container.helper(user, "board-tidy", &json!({ "sweeps": [{ "folder": folder, "paths": ["*", ".*"], "unwritten_for": 0 }] }));
    let left = || container.sh("cd /tmp/board/builder && find . -mindepth 1 | sort");
    assert_eq!(container.run("work", &["sh", "-euc", "umask 0002; cd /tmp/board/builder; mkdir both see .hidden; echo x > see/paint.png; echo x > .hidden/file"]).err, "");
    // The CLIs' users have no shell.
    let writes = "import os; os.umask(0o002); os.chdir('/tmp/board/builder'); os.makedirs('claude-1002/deep'); os.mkdir('both/of-claude'); os.symlink('/home/claude', 'home')\n\
                  for path in ['claude-1002/deep/file', 'both/of-claude/file']: open(path, 'w').write('x')";
    assert_eq!(container.run("claude", &["python3", "-c", writes]).err, "");
    container.sh("echo x > /home/claude/kept && chown claude:claude /home/claude/kept");

    // The assistant's commands reach nothing of a builder's run.
    let refused = tidy("quiet", "/tmp/board/builder");
    assert_eq!((&refused["removed"], &refused["left"]), (&json!(0), &json!(1)), "{refused}");
    // What somebody made goes with everything that others put into it. The rest is somebody else's.
    assert_eq!(tidy("work", "/tmp/board/builder"), json!({ "ok": true, "removed": 3, "left": 0, "why": [] }));
    assert_eq!(left(), "./claude-1002\n./claude-1002/deep\n./claude-1002/deep/file\n./home\n");
    assert_eq!(tidy("claude", "/tmp/board/builder"), json!({ "ok": true, "removed": 2, "left": 0, "why": [] }));
    assert_eq!(left(), "");
    assert_eq!(container.sh("cat /home/claude/kept; stat -c '%a %U %G' /tmp/board/builder"), "x\n3770 root tmp-builder\n");
}

#[test]
#[ignore = "needs root"]
fn the_service_of_a_project_starts_again_when_it_goes() {
    let container = Container::workspace();
    let asked = container.ask("runner", "project2", &sh("echo runs; sleep 1000"));
    asked.wait_for("runs");
    container.sh("pkill -9 -x tilee-serve -u project2");
    container.wait_for("start.service-restarted user=project2");
    // Whoever asks meanwhile waits on the same socket.
    assert_eq!(container.script("project2", "echo again").out, "again\n");
    // What ran without a service still ends with whoever asked for it.
    drop(asked);
    eventually("it ends", || container.processes_of("project2").is_empty());
}

#[test]
#[ignore = "needs root"]
fn a_program_that_signals_whoever_ends_it_ends_all_the_same() {
    let container = Container::workspace();
    // One process after the other, each of which is gone before anybody can signal it alone, and one that stays. Both
    // stop or end every other process of their user, without a pause.
    let chain = "while True:\n\
                 \x20   try: os.kill(-1, signal.SIG)\n\
                 \x20   except OSError: pass\n\
                 \x20   if os.fork(): os._exit(0)\n";
    let stays = "while True:\n\
                 \x20   try: os.kill(-1, signal.SIG)\n\
                 \x20   except OSError: pass\n";
    for (program, signal) in [(chain, "SIGSTOP"), (chain, "SIGKILL"), (stays, "SIGSTOP"), (stays, "SIGKILL")] {
        // It detaches itself from what the service looks after, which nothing but the end of all of them reaches then.
        let program = format!("import os, signal\nif os.fork(): os._exit(0)\nos.setsid()\n{}", program.replace("SIG)", &format!("{signal})")));
        for _ in 0..5 {
            let asked = container.ask("runner", "project1", &sh(&format!("echo runs; exec python3 -c '{program}'")));
            asked.wait_for("runs");
            // While it goes on: each time, everything is gone after one signal.
            std::thread::sleep(std::time::Duration::from_millis(100));
            let asks = std::time::Instant::now();
            assert_eq!(container.control("project1", json!({ "control": "end-all" }))["left"], 0, "{signal}: {program}");
            assert!(asks.elapsed().as_secs() < 3, "{signal}: {program}");
            assert_eq!(container.left_by_programs("project1"), [""; 0]);
        }
    }
    assert_eq!(container.script("project1", "echo again").out, "again\n");
}
