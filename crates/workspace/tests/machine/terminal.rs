//! A program in a terminal of its own. This needs neither root nor a container.

use std::io::Write as _;
use std::os::unix::process::CommandExt as _;
use std::process::{Command, Output, Stdio};

fn in_a_terminal(args: &[&str], typed: &str) -> Output {
    let mut asked = Command::new(env!("CARGO_BIN_EXE_tilee-workspace"));
    asked.arg0("board-terminal").args(args).env("GIVEN", "yes").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut asked = asked.spawn().unwrap();
    asked.stdin.take().unwrap().write_all(typed.as_bytes()).unwrap();
    asked.wait_with_output().unwrap()
}

#[test]
fn a_program_has_a_screen_and_hears_what_is_typed() {
    // Only a terminal of its own can be opened by this name.
    let script = r#"[ -t 0 ] && [ -t 1 ] && [ -t 2 ] && stty size; echo "$GIVEN $1" > /dev/tty; read line; echo "heard $line"; exit 7"#;
    let ran = in_a_terminal(&["1000", "50", "sh", "-c", script, "sh", "two words"], "a code\r");
    // What was typed is not shown.
    assert_eq!((String::from_utf8_lossy(&ran.stdout).as_ref(), ran.status.code()), ("50 1000\r\nyes two words\r\nheard a code\r\n", Some(7)));
    assert_eq!(String::from_utf8_lossy(&ran.stderr), "");
}

#[test]
fn how_a_program_ends_is_passed_on_and_so_is_why_it_does_not_start() {
    let much = in_a_terminal(&["80", "24", "sh", "-c", "yes | head -c 300000; kill -KILL $$"], "");
    assert_eq!((much.stdout.len(), much.status.code()), (450_000, Some(137)));
    let missing = in_a_terminal(&["80", "24", "/nothing/here"], "");
    assert_eq!((String::from_utf8_lossy(&missing.stderr).as_ref(), missing.status.code()), ("/nothing/here: No such file or directory (os error 2)\n", Some(1)));
    assert_eq!(in_a_terminal(&["80", "sh"], "").status.code(), Some(2));
}
