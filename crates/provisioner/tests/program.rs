//! `board-provisioner` as Docker runs it.

use std::io::{BufRead as _, BufReader};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::process::CommandExt as _;
use std::path::Path;
use std::process::{Command, Output, Stdio};

use rustix::process::{Pid, Signal, geteuid, kill_process};

fn program(state: &Path, words: &[&str]) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_tilee-provisioner"));
    command.env_clear().env("PROVISION_STATE_DIR", state).args(words);
    command
}

fn said(output: &Output) -> (Option<i32>, String, String) {
    let text = |bytes: &[u8]| String::from_utf8(bytes.to_vec()).unwrap();
    (output.status.code(), text(&output.stdout), text(&output.stderr))
}

#[test]
fn runs_until_docker_stops_it_and_never_as_root() {
    let state = tempfile::tempdir().unwrap();
    std::fs::set_permissions(state.path(), PermissionsExt::from_mode(0o777)).unwrap();
    let mut run = program(state.path(), &["run"]);
    if geteuid().is_root() {
        let (code, out, _) = said(&run.output().unwrap());
        assert_eq!(code, Some(1));
        assert!(out.trim_end().ends_with(r#" error provisioner.refused reason="it does not run as root""#), "{out}");
        run.uid(4411);
    }
    let mut running = run.stdout(Stdio::piped()).spawn().unwrap();
    let mut lines = BufReader::new(running.stdout.take().unwrap()).lines().map(Result::unwrap);
    assert!(lines.next().unwrap().contains(" provisioner.started machine=main "));
    kill_process(Pid::from_child(&running), Signal::TERM).unwrap();
    let last: Vec<String> = lines.collect();
    assert!(last.iter().any(|line| line.ends_with(" provisioner.stopping signal=SIGTERM")) && last.last().unwrap().ends_with(" provisioner.stopped"), "{last:?}");
    assert_eq!(running.wait().unwrap().code(), Some(0));
}

#[test]
fn what_is_not_right_stops_it_at_once() {
    let state = tempfile::tempdir().unwrap();
    let wrong = program(state.path(), &["status"]).env("PROVISION_MACHINE", "A").env("PROVISION_PIDS", "many").output().unwrap();
    let (code, out, err) = said(&wrong);
    assert_eq!((code, &*out), (Some(1), ""));
    assert!(err.starts_with("board-provisioner: the settings are not right: PROVISION_MACHINE must be ") && err.contains("; PROVISION_PIDS must be "), "{err}");

    let (code, out, err) = said(&program(state.path(), &["nonsense"]).output().unwrap());
    assert_eq!((code, &*out), (Some(2), ""));
    let (help, words, _) = said(&program(state.path(), &["--help"]).output().unwrap());
    assert_eq!((help, words), (Some(0), err));
}
