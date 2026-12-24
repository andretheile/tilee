//! What an operator's command asks the running hub, which is another process: something that only that one knows, such as
//! what goes on right now, or can do, such as putting a workspace to sleep.
//!
//! The hub answers on a socket in its data folder, which nobody can open but the user that it runs as. Each connection is
//! one question and its answer, a line of JSON each.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tilee_kit::Kit;
use tokio::io::{AsyncBufReadExt as _, AsyncReadExt as _, AsyncWriteExt as _, BufReader};
use tokio::net::UnixStream;
use tokio::time::timeout;

use crate::socket;

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(crate) enum Question {
    /// What the workspace of the account is used for, or all of them.
    Busy {
        account: Option<String>,
    },
    /// Put it to sleep. `anyway`: also when its account does not let it.
    Sleep {
        account: String,
        anyway: bool,
    },
    Wake {
        account: String,
    },
    /// No question: the operator said something else of who may be believed, so [`Trusted`](crate::Trusted) is news.
    Trusted {
        account: String,
    },
}

/// Lines, or why it is not so.
type Said = Result<Vec<String>, String>;

/// The most bytes that a question has.
const QUESTION: u64 = 4 * 1024;
/// How long a program that connects may take to ask.
const ASKING: Duration = Duration::from_secs(10);

fn place(data: &Path) -> PathBuf {
    data.join("running.sock")
}

/// Answers for as long as the hub works. A hub that cannot goes on without: an operator is told that then.
pub(crate) fn listen<F>(kit: &Arc<Kit>, answers: impl Fn(Question) -> F + Send + Sync + 'static)
where
    F: Future<Output = Said> + Send + 'static,
{
    let (of, answers) = (Arc::clone(kit), Arc::new(answers));
    kit.work.stay(async move {
        let place = socket::Place(place(&of.settings.data_dir));
        let listener = match socket::bind(&place.0, 0o600, &of.log).await {
            Ok(listener) => listener,
            Err(why) => return of.log.warn("commands.not-heard", &[("why", &why)]),
        };
        loop {
            // One that cannot be taken now is the fault of what it came from, or there are too many files open.
            let Ok((stream, _)) = listener.accept().await else {
                tokio::time::sleep(Duration::from_secs(1)).await;
                continue;
            };
            let (mut stream, answers) = (BufReader::new(stream), Arc::clone(&answers));
            of.work.stay(async move {
                if let Ok(Some(question)) = timeout(ASKING, read(&mut stream)).await {
                    // Whoever asked may have gone.
                    _ = write(&mut stream, &answers(question).await).await;
                }
            });
        }
    });
}

/// Asks the hub that runs on this data; `None` when there is none, or it says nothing within `wait`.
pub(crate) async fn ask(kit: &Kit, question: &Question, wait: Duration) -> Option<Said> {
    let answer = async {
        let mut stream = BufReader::new(UnixStream::connect(place(&kit.settings.data_dir)).await.ok()?);
        write(&mut stream, question).await?;
        let mut line = String::new();
        stream.read_line(&mut line).await.ok()?;
        serde_json::from_str(&line).ok()
    };
    timeout(wait, answer).await.ok().flatten()
}

async fn read<T: DeserializeOwned>(stream: &mut BufReader<UnixStream>) -> Option<T> {
    let mut line = String::new();
    stream.take(QUESTION).read_line(&mut line).await.ok()?;
    serde_json::from_str(&line).ok()
}

async fn write(stream: &mut BufReader<UnixStream>, what: &impl Serialize) -> Option<()> {
    let mut line = serde_json::to_vec(what).ok()?;
    line.push(b'\n');
    stream.write_all(&line).await.ok()
}
