//! Another program that is started here: `docker`, `curl`, or one of the release's scripts.

use std::ffi::OsStr;
use std::fmt::{self, Display, Formatter};
use std::io;
use std::path::Path;
use std::process::{ExitStatus, Stdio};
use std::sync::{Arc, LazyLock};

use rustix::process::{Pid, Signal, kill_process};
use tokio::io::{AsyncBufReadExt as _, AsyncRead, AsyncReadExt as _, AsyncWriteExt as _, BufReader};
use tokio::process::{Child, Command};
use tokio::runtime::Handle;
use tokio::sync::{OwnedRwLockReadGuard, RwLock};
use tokio::{select, try_join};

/// It has this program's environment and no input, and is told to end when nobody waits for it any more.
pub struct Program {
    command: Command,
    input: Option<String>,
}

/// Something that did not do what it was to do.
#[derive(Debug)]
pub struct Failed {
    /// The program with its first words, which hold no secret.
    what: String,
    /// What it ended with. None when it was not there, or was ended from outside.
    pub code: Option<i32>,
}

impl Failed {
    pub fn to(what: impl Into<String>) -> Self {
        Self { what: what.into(), code: None }
    }
}

impl Display for Failed {
    fn fmt(&self, f: &mut Formatter<'_>) -> fmt::Result {
        match self.code {
            Some(code) => write!(f, "{} ended with {code}", self.what),
            None => write!(f, "{} did not run to its end", self.what),
        }
    }
}
impl std::error::Error for Failed {}

/// Each program that runs has this to read.
static RUNNING: LazyLock<Arc<RwLock<()>>> = LazyLock::new(Arc::default);

/// Waits until every program that was started here has ended, also those that were broken off.
pub async fn all_ended() {
    _ = RUNNING.write().await;
}

/// A program that runs. Broken off, it ends in its own way: a backup lets go on what it has paused, and Docker starts the
/// container that it has made, which would stay there for good otherwise.
struct Running {
    child: Option<Child>,
    here: Option<OwnedRwLockReadGuard<()>>,
}

impl Drop for Running {
    fn drop(&mut self) {
        let (Some(mut child), Some(here), Ok(tasks)) = (self.child.take(), self.here.take(), Handle::try_current()) else { return };
        if let Some(id) = child.id().and_then(|id| Pid::from_raw(id.cast_signed())) {
            _ = kill_process(id, Signal::TERM);
            tasks.spawn(async move {
                _ = child.wait().await;
                drop(here);
            });
        }
    }
}

impl Program {
    pub fn new(name: impl AsRef<OsStr>, arguments: &[&str]) -> Self {
        let mut command = Command::new(name);
        command.args(arguments).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).kill_on_drop(true);
        Self { command, input: None }
    }

    pub fn docker(arguments: &[&str]) -> Self {
        Self::new("docker", arguments)
    }

    /// Runs there.
    pub fn at(mut self, folder: &Path) -> Self {
        self.command.current_dir(folder);
        self
    }

    /// Has this in its environment too.
    pub fn with(mut self, name: &str, value: impl AsRef<OsStr>) -> Self {
        self.command.env(name, value);
        self
    }

    /// Reads this. So nobody on the machine sees a secret, as they would on its command line.
    pub fn reads(mut self, input: String) -> Self {
        self.command.stdin(Stdio::piped());
        self.input = Some(input);
        self
    }

    /// Writes all that it says there, or only what it complains of.
    pub fn writes(mut self, out: impl Into<Stdio>, complains: impl Into<Stdio>) -> Self {
        self.command.stdout(out).stderr(complains);
        self
    }
    pub fn complains(mut self, to: impl Into<Stdio>) -> Self {
        self.command.stderr(to);
        self
    }

    /// What it is, for when it fails.
    fn is(&self) -> String {
        let command = self.command.as_std();
        let words = [command.get_program()].into_iter().chain(command.get_args().take(2));
        words.map(OsStr::to_string_lossy).collect::<Vec<_>>().join(" ")
    }

    /// Starts it, gives it what it reads, and has this done with it until its end.
    async fn runs<T>(mut self, does: impl AsyncFnOnce(&mut Child) -> io::Result<(ExitStatus, T)>) -> Result<T, Failed> {
        let what = self.is();
        let here = Arc::clone(&RUNNING).read_owned().await;
        let ended = async {
            let mut running = Running { child: Some(self.command.spawn()?), here: Some(here) };
            let child = running.child.as_mut().expect("it has just been started");
            if let Some((mut stdin, input)) = child.stdin.take().zip(self.input) {
                // One that does not read it says itself what it misses.
                _ = stdin.write_all(input.as_bytes()).await;
            }
            does(child).await
        };
        match ended.await {
            Ok((status, said)) if status.success() => Ok(said),
            Ok((status, _)) => Err(Failed { what, code: status.code() }),
            Err(error) => Err(Failed::to(format!("{what} ({error})"))),
        }
    }

    /// Runs it to its end.
    pub async fn ends(self) -> Result<(), Failed> {
        self.runs(async |child| Ok((child.wait().await?, ()))).await
    }

    /// The same, while the person talks with it themselves.
    pub async fn ends_in_front(mut self) -> Result<(), Failed> {
        self.command.stdin(Stdio::inherit()).stdout(Stdio::inherit()).stderr(Stdio::inherit());
        self.ends().await
    }

    /// What it writes, without the end of its last line.
    pub async fn says(mut self) -> Result<String, Failed> {
        self.command.stdout(Stdio::piped());
        self.runs(async |child| {
            let (ended, said, _) = hears(child).await?;
            Ok((ended, said))
        })
        .await
    }

    /// The same. When it fails, that is all that it said, and not only what it ended with.
    pub async fn says_or_why(self) -> Result<String, String> {
        let (ended, said, complained) = self.says_both().await;
        if ended.is_ok() { Ok(said) } else { Err(join(&said, &complained)) }
    }

    /// All that it says, however it ends.
    pub async fn says_all(self) -> String {
        let (_, said, complained) = self.says_both().await;
        join(&said, &complained)
    }

    /// How it ends, and what it writes until then.
    pub async fn says_however_it_ends(self) -> (Result<(), Failed>, String) {
        let (ended, said, _) = self.says_both().await;
        (ended, said)
    }

    async fn says_both(mut self) -> (Result<(), Failed>, String, String) {
        self.command.stdout(Stdio::piped()).stderr(Stdio::piped());
        let (mut said, mut complained) = (String::new(), String::new());
        let ended = self.runs(async |child| {
            let ended;
            (ended, said, complained) = hears(child).await?;
            Ok((ended, ()))
        });
        (ended.await, said, complained)
    }

    /// Hands on each line while it runs.
    pub async fn ends_saying(mut self, mut hears: impl AsyncFnMut(String)) -> Result<(), Failed> {
        fn lines(from: Option<impl AsyncRead>) -> tokio::io::Lines<BufReader<impl AsyncRead>> {
            BufReader::new(from.expect("it was asked for")).lines()
        }
        self.command.stdout(Stdio::piped()).stderr(Stdio::piped());
        self.runs(async |child| {
            let (mut says, mut complains) = (lines(child.stdout.take()), lines(child.stderr.take()));
            loop {
                select! {
                    Ok(Some(line)) = says.next_line() => hears(line).await,
                    Ok(Some(line)) = complains.next_line() => hears(line).await,
                    else => break,
                }
            }
            Ok((child.wait().await?, ()))
        })
        .await
    }
}

/// How it ends, and what it says and complains of until then, as far as anybody asked for that.
async fn hears(child: &mut Child) -> io::Result<(ExitStatus, String, String)> {
    async fn all(from: Option<impl AsyncRead + Unpin>) -> io::Result<String> {
        let mut said = vec![];
        if let Some(mut from) = from {
            from.read_to_end(&mut said).await?;
        }
        Ok(String::from_utf8_lossy(&said).trim_end_matches('\n').to_owned())
    }
    let (said, complained) = (all(child.stdout.take()), all(child.stderr.take()));
    try_join!(child.wait(), said, complained)
}

fn join(said: &str, complained: &str) -> String {
    [said, complained].into_iter().filter(|said| !said.is_empty()).collect::<Vec<_>>().join("\n")
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use tokio::time::{sleep, timeout};

    use super::*;

    #[tokio::test]
    async fn one_that_is_broken_off_ends_in_its_own_way() {
        let folder = tempfile::tempdir().unwrap();
        let [begun, ended] = ["begun", "ended"].map(|name| folder.path().join(name));
        let backup = Program::new("bash", &["-c", "trap 'touch ended' EXIT; touch begun; sleep 20 & wait"]).at(folder.path());
        let begins = async {
            while !begun.exists() {
                sleep(Duration::from_millis(10)).await;
            }
        };
        select! {
            _ = backup.ends() => panic!("it takes longer"),
            () = begins => {}
        }
        timeout(Duration::from_secs(10), all_ended()).await.expect("it was told to end");
        assert!(ended.exists());
    }

    #[tokio::test]
    async fn what_it_says_and_complains_of_is_heard() {
        let speaks = |end: &str| Program::new("sh", &["-c", &format!("echo one; echo two >&2; exit {end}")]);
        assert_eq!(speaks("0").says().await.unwrap(), "one");
        assert_eq!(speaks("3").says().await.unwrap_err().code, Some(3));
        assert_eq!(speaks("3").says_or_why().await.unwrap_err(), "one\ntwo");
        assert_eq!(speaks("0").says_all().await, "one\ntwo");
    }
}
