//! Who runs as whom.
//!
//! The runner cannot switch users, and holds the workspace's token and secrets. So whatever works with what an agent
//! or a tile may have written runs as another user, whose service starts it (`tilee_workspace::exec`). That
//! user's rights are all that it has.

use std::collections::BTreeMap;
use std::os::fd::OwnedFd;
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use rustix::pipe::{PipeFlags, pipe_with};
use tilee_workspace::exec::{self, Answer, Program};
use tilee_workspace::refusal::{About as _, Refusal, Result};
use tokio::io::{AsyncBufReadExt as _, AsyncReadExt as _, AsyncWriteExt as _, BufReader, Lines};
use tokio::net::unix::pipe::{Receiver, Sender};
use tokio::sync::watch;
use tokio::time::timeout;

/// A service answers at once, but for the 10 seconds that an end of all its user's processes may take. One that says
/// nothing for so long was stopped, or hangs.
const ANSWER: Duration = Duration::from_secs(30);
/// More than any program says that is run to its end.
const MOST: u64 = 256 << 20;
/// So much of what a program says is wrong is kept: its end.
const ERRORS: usize = 8 * 1024;

/// The users of the image that the runner has programs started as.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum User {
    /// Whose the repository is.
    Work,
}

impl User {
    fn service(self) -> &'static str {
        match self {
            Self::Work => "work",
        }
    }
}

/// A program, with everything that it gets.
#[derive(Clone, Debug)]
pub struct Command {
    /// By its full path, which is all that some services start.
    pub program: String,
    pub args: Vec<String>,
    /// Nothing of the runner's own environment goes with it.
    pub env: BTreeMap<String, String>,
    pub folder: PathBuf,
}

/// What a program said until it ended.
#[derive(Debug)]
pub struct Output {
    /// Its exit code, or the signal that ended it as a negative number.
    pub exit: i32,
    pub out: Vec<u8>,
    /// The end of what it said was wrong.
    pub errors: String,
}

/// A copy of it is the same one.
#[derive(Clone)]
pub struct Users(Arc<How>);

enum How {
    /// Each user has its service. Nothing in the container can start one again, so what went away is remembered here.
    Apart { gone: watch::Sender<Option<String>> },
    /// Everything runs as the runner itself, for tests on one machine.
    Together,
}

impl Users {
    pub fn apart() -> Self {
        Self(Arc::new(How::Apart { gone: watch::Sender::new(None) }))
    }

    pub fn together() -> Self {
        Self(Arc::new(How::Together))
    }

    pub fn are_apart(&self) -> bool {
        matches!(*self.0, How::Apart { .. })
    }

    /// Waits until a service is gone without which the workspace does not work, and says which. Only a new start of the
    /// container helps then.
    pub async fn gone(&self) -> String {
        if let How::Apart { gone } = &*self.0
            && let Ok(gone) = gone.subscribe().wait_for(Option::is_some).await
        {
            return gone.clone().unwrap_or_default();
        }
        std::future::pending().await
    }

    /// Runs a program to its end.
    pub async fn run(&self, user: User, command: Command, input: Vec<u8>) -> Result<Output> {
        let name = command.program.clone();
        let (theirs, to) = pipe()?;
        let (from, says) = pipe()?;
        let (from_errors, complains) = pipe()?;
        let running = self.start(user, command, [theirs, says, complains]).await.about(&name)?;
        let (mut to, from, mut from_errors) = (Sender::from_owned_fd(to)?, Receiver::from_owned_fd(from)?, Receiver::from_owned_fd(from_errors)?);
        let give = async {
            // It may end before it has read everything.
            let _ = to.write_all(&input).await;
            drop(to);
        };
        let take = async {
            let mut out = Vec::new();
            from.take(MOST + 1).read_to_end(&mut out).await.map(|_| out)
        };
        let take_errors = async {
            let (mut errors, mut piece) = (Vec::new(), [0; 4096]);
            while let Ok(got @ 1..) = from_errors.read(&mut piece).await {
                errors.extend_from_slice(&piece[..got]);
                errors.drain(..errors.len().saturating_sub(ERRORS));
            }
            String::from_utf8_lossy(&errors).into_owned()
        };
        let ((), out, errors, exit) = tokio::join!(give, take, take_errors, running.end());
        let (out, exit) = (out?, exit.inspect_err(|refusal| self.lost(user, refusal)).about(&name)?);
        if out.len() as u64 > MOST {
            return Err(Refusal::new("EFBIG", format!("{name}: it said more than {} MB", MOST >> 20)));
        }
        Ok(Output { exit, out, errors })
    }

    async fn start(&self, user: User, command: Command, files: [OwnedFd; 3]) -> Result<Running> {
        let Command { program, args, env, folder } = command;
        match &*self.0 {
            How::Together => {
                let [input, out, errors] = files.map(Stdio::from);
                let mut started = tokio::process::Command::new(program);
                started.args(args).env_clear().envs(env).current_dir(folder).stdin(input).stdout(out).stderr(errors).process_group(0).kill_on_drop(true);
                Ok(Running::Child(Box::new(started.spawn()?)))
            }
            How::Apart { .. } => {
                let argv = std::iter::once(program).chain(args).map(Into::into).collect();
                let program = Program { argv, env: env.into_iter().map(|(name, value)| (name, value.into())).collect(), cwd: folder.into(), fds: vec![0, 1, 2] };
                let started = Self::ask(user, program, files).await;
                started.inspect_err(|refusal| self.lost(user, refusal))
            }
        }
    }

    /// Has the user's service start a program. The connection stands for it: when it ends, the program does too.
    async fn ask(user: User, program: Program, files: [OwnedFd; 3]) -> Result<Running> {
        let service = user.service();
        let asked = tokio::task::spawn_blocking(move || exec::ask(service, &program, &files)).await.map_err(|_| gone(service, "the request was cut off"))?;
        let stream: UnixStream = asked.map_err(|refusal| gone(service, &refusal.message))?;
        stream.set_nonblocking(true)?;
        let mut said = BufReader::new(tokio::net::UnixStream::from_std(stream)?).lines();
        match timeout(ANSWER, answer(service, &mut said)).await {
            Err(_) => Err(gone(service, &format!("it did not answer within {} seconds", ANSWER.as_secs()))),
            Ok(Ok(Answer::Started { .. })) => Ok(Running::Held { service, said }),
            Ok(Ok(Answer::Failed { error, message })) => Err(Refusal { code: error, message }),
            Ok(Ok(Answer::Refused { refused, .. })) => Err(Refusal::new("EACCES", refused)),
            Ok(Ok(other)) => Err(Refusal::new("EPROTO", format!("the {service} service answered {other:?}"))),
            Ok(Err(refusal)) => Err(refusal),
        }
    }

    /// Remembers a service that is gone.
    fn lost(&self, user: User, refusal: &Refusal) {
        if let How::Apart { gone } = &*self.0
            && refusal.is(GONE)
        {
            gone.send_if_modified(|gone| gone.is_none() && gone.replace(format!("{}: {refusal}", user.service())).is_none());
        }
    }
}

/// The code of a refusal by which a service is gone.
const GONE: &str = "ESERVICE";

fn gone(service: &str, why: &str) -> Refusal {
    Refusal::new(GONE, format!("the {service} service is gone: {why}"))
}

/// The next answer of a service.
async fn answer(service: &str, said: &mut Lines<BufReader<tokio::net::UnixStream>>) -> Result<Answer> {
    let line = said.next_line().await.ok().flatten().ok_or_else(|| gone(service, "it went away"))?;
    serde_json::from_str(&line).map_err(|error| gone(service, &format!("it answers what cannot be read ({error})")))
}

/// A program that runs. It ends when this value is dropped.
enum Running {
    Held { service: &'static str, said: Lines<BufReader<tokio::net::UnixStream>> },
    Child(Box<tokio::process::Child>),
}

impl Running {
    /// Waits for its end; its exit code, or the signal that ended it as a negative number.
    async fn end(self) -> Result<i32> {
        match self {
            Self::Held { service, mut said } => loop {
                if let Answer::Ended { exit } = answer(service, &mut said).await? {
                    return Ok(exit);
                }
            },
            Self::Child(mut child) => {
                use std::os::unix::process::ExitStatusExt as _;
                let status = child.wait().await?;
                Ok(status.code().or(status.signal().map(|signal| -signal)).unwrap_or(-1))
            }
        }
    }
}

/// Where one end is read, and the other written.
fn pipe() -> Result<(OwnedFd, OwnedFd)> {
    Ok(pipe_with(PipeFlags::CLOEXEC)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shell(script: &str) -> Command {
        Command { program: "/bin/sh".into(), args: vec!["-c".into(), script.into()], env: BTreeMap::from([("GIVEN".into(), "yes".into())]), folder: "/".into() }
    }

    #[tokio::test]
    async fn a_program_gets_what_it_is_given_and_nothing_else() {
        let users = Users::together();
        let said = users.run(User::Work, shell("cat; echo \"$GIVEN ${HOME-none}\"; pwd; echo wrong >&2; exit 3"), b"in\n".to_vec()).await.unwrap();
        assert_eq!((said.exit, said.out.as_slice(), said.errors.as_str()), (3, &b"in\nyes none\n/\n"[..], "wrong\n"));
        assert_eq!(users.run(User::Work, shell("kill -9 $$"), Vec::new()).await.unwrap().exit, -9);
        let missing = Command { program: "/nothing/here".into(), ..shell("") };
        assert_eq!(users.run(User::Work, missing, Vec::new()).await.unwrap_err().code, "ENOENT");
    }

    #[tokio::test]
    async fn much_goes_in_and_out_at_once() {
        let much: Vec<u8> = (0..4_000_000_u32).map(|n| n as u8).collect();
        let said = Users::together().run(User::Work, shell("cat; yes | head -c 100000 >&2"), much.clone()).await.unwrap();
        assert_eq!((said.out == much, said.errors.len()), (true, ERRORS));
        // One that reads nothing of it ends all the same.
        assert_eq!(Users::together().run(User::Work, shell("exit 0"), much).await.unwrap().exit, 0);
    }
}
