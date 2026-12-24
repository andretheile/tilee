//! A program that is run to its end: with arguments that no shell reads, an environment that has nothing of this
//! program's own, a limit of time, and as much of its output as anybody needs.

use std::fmt;
use std::os::unix::process::ExitStatusExt as _;
use std::process::{ExitStatus, Stdio};
use std::time::Duration;

use anyhow::{Context as _, Result};
use rustix::process::{Pid, Signal, kill_process_group};
use tokio::io::{AsyncRead, AsyncReadExt as _, AsyncWriteExt as _};
use tokio::process::Command;
use tokio::time::timeout;

/// How much of an output is kept: its end, where a failure is told.
const KEPT: usize = 32 << 20;
/// How much of a line is told while the program runs.
const LINE: usize = 4096;
/// How long a program may take to end when it is asked to.
const TO_END: Duration = Duration::from_secs(10);

pub(super) struct Ran {
    pub ended: Ended,
    pub out: String,
    pub err: String,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum Ended {
    With(ExitStatus),
    TooLate,
}

impl Ran {
    pub fn is_ok(&self) -> bool {
        self.code() == Some(0)
    }

    pub fn code(&self) -> Option<i32> {
        match self.ended {
            Ended::With(status) => status.code(),
            Ended::TooLate => None,
        }
    }
}

impl fmt::Display for Ended {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TooLate => f.write_str("did not end in time"),
            Self::With(status) => match (status.code(), status.signal()) {
                (Some(code), _) => write!(f, "ended with exit code {code}"),
                (None, signal) => write!(f, "was ended by signal {}", signal.unwrap_or_default()),
            },
        }
    }
}

/// Runs `command` in the environment that it has been given and in no other, with `input` on its standard input, and
/// tells every line of its output as it comes. After `within` it is ended, and everything that it started with it.
pub(super) async fn run(mut command: Command, input: &str, within: Duration, on_line: impl FnMut(&str)) -> Result<Ran> {
    let name = command.as_std().get_program().to_string_lossy().into_owned();
    let (stdin, stdout, stderr) = (Stdio::piped(), Stdio::piped(), Stdio::piped());
    let child = command.current_dir("/").process_group(0).stdin(stdin).stdout(stdout).stderr(stderr).spawn();
    let mut child = child.with_context(|| format!("{name} could not be started"))?;
    let mut group = Group(child.id().and_then(|id| Pid::from_raw(i32::try_from(id).ok()?)));
    let (Some(mut stdin), Some(stdout), Some(stderr)) = (child.stdin.take(), child.stdout.take(), child.stderr.take()) else { unreachable!("all three are pipes") };

    let written = async move {
        // One that does not read its input has ended without it, or says itself what it misses.
        _ = stdin.write_all(input.as_bytes()).await;
    };
    let (mut out, mut err) = (vec![], vec![]);
    let ended = {
        let all = async { tokio::join!(written, read(stdout, &mut out, on_line), read(stderr, &mut err, |_| ()), child.wait()).3 };
        tokio::pin!(all);
        let mut late = false;
        let mut limit = within;
        let mut signals = [Signal::TERM, Signal::KILL].into_iter();
        loop {
            if let Ok(status) = timeout(limit, &mut all).await {
                group.0 = None;
                break if late { Ended::TooLate } else { Ended::With(status?) };
            }
            let Some(signal) = signals.next() else { break Ended::TooLate };
            group.signal(signal);
            (late, limit) = (true, TO_END);
        }
    };
    let text = |bytes: Vec<u8>| String::from_utf8_lossy(&bytes).into_owned();
    Ok(Ran { ended, out: text(out), err: text(err) })
}

/// A program and everything that it started, which does not outlive whoever runs it.
struct Group(Option<Pid>);

impl Group {
    fn signal(&self, signal: Signal) {
        _ = self.0.map(|group| kill_process_group(group, signal));
    }
}

impl Drop for Group {
    fn drop(&mut self) {
        self.signal(Signal::KILL);
    }
}

async fn read(mut from: impl AsyncRead + Unpin, kept: &mut Vec<u8>, mut on_line: impl FnMut(&str)) {
    let mut chunk = [0; 8192];
    let mut line = vec![];
    let mut tell = |line: &mut Vec<u8>| on_line(&String::from_utf8_lossy(&std::mem::take(line)));
    while let Ok(read @ 1..) = from.read(&mut chunk).await {
        let chunk = &chunk[..read];
        kept.extend_from_slice(chunk);
        if kept.len() > 2 * KEPT {
            kept.drain(..kept.len() - KEPT);
        }
        for (at, part) in chunk.split(|byte| *byte == b'\n').enumerate() {
            if at > 0 {
                tell(&mut line);
            }
            line.extend(part.iter().take(LINE - line.len()));
        }
    }
    if !line.is_empty() {
        tell(&mut line);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bash(script: &str) -> Command {
        let mut command = Command::new("/bin/bash");
        command.env_clear().args(["-c", script]);
        command
    }

    #[tokio::test]
    async fn tells_each_line_as_it_comes_and_how_the_program_ended() {
        let mut lines = vec![];
        let ran = run(bash("read -r one; echo \"$one\"; pwd; printf 'no\\nend'; echo why >&2; exit 3"), "a\n", TO_END, |line| lines.push(line.to_owned())).await.unwrap();
        assert_eq!(lines, ["a", "/", "no", "end"]);
        assert_eq!((ran.is_ok(), ran.ended.to_string(), &*ran.out, &*ran.err), (false, "ended with exit code 3".into(), "a\n/\nno\nend", "why\n"));
        let mut long = 0;
        run(bash("head -c 9000 /dev/zero; echo; echo x"), "", TO_END, |line| long = long.max(line.len())).await.unwrap();
        assert_eq!(long, LINE);
    }

    #[tokio::test]
    async fn a_program_has_nothing_of_this_ones_environment_and_need_not_read_its_input() {
        let ran = run(bash("exec 0<&-; env"), &"x".repeat(1 << 20), TO_END, |_| ()).await.unwrap();
        assert!(ran.is_ok() && !ran.out.contains("CARGO") && !ran.out.contains("HOME="), "{}", ran.out);
    }

    #[tokio::test]
    async fn one_that_takes_too_long_is_ended_with_all_it_started() {
        let ran = run(bash("sleep 60 & echo $!; wait"), "", Duration::from_millis(300), |_| ()).await.unwrap();
        assert_eq!(ran.ended, Ended::TooLate);
        let started = Pid::from_raw(ran.out.trim().parse().unwrap()).unwrap();
        // Gone, or not yet waited for by whoever inherited it. It lets go of its output a moment before.
        let runs = || std::fs::read_to_string(format!("/proc/{}/stat", started.as_raw_nonzero())).is_ok_and(|state| !state.contains(") Z "));
        let ends = async {
            while runs() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        };
        timeout(TO_END, ends).await.unwrap();
    }

    #[tokio::test]
    async fn nothing_goes_on_that_nobody_waits_for() {
        let folder = tempfile::tempdir().unwrap();
        let (begun, over) = (folder.path().join("begun"), folder.path().join("over"));
        let script = format!("(touch {}; sleep 1; touch {}) & wait", begun.display(), over.display());
        let ran = tokio::spawn(run(bash(&script), "", TO_END, |_| ()));
        while !begun.exists() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        ran.abort();
        tokio::time::sleep(Duration::from_millis(1500)).await;
        assert!(!over.exists());
    }

    #[tokio::test]
    async fn one_that_is_not_there_is_an_error() {
        let error = run(Command::new("/nowhere/docker"), "", TO_END, |_| ()).await.err().unwrap();
        assert!(format!("{error:#}").starts_with("/nowhere/docker could not be started: "));
    }
}
