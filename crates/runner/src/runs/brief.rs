//! What an assistant that begins anew is told of the workspace: its tiles, who sees them, and the names of its notes. It would
//! ask for them first in every conversation, and each question costs it seconds. `bin/board brief` says them, as the user of
//! the run's commands and by the same rights.

use std::collections::BTreeMap;
use std::path::Path;
use std::time::Duration;

use rustix::process::Pid;
use tilee_rules::text::is_control_or_bidi;
use tilee_workspace::refusal::{Refusal, Result};
use tokio::io::AsyncReadExt as _;
use tokio::time::timeout;

use crate::users::{Command, Running, User, Users};

/// The answer waits for it, so it has no longer than the agent would take to ask for it.
const WITHIN: Duration = Duration::from_secs(3);
/// An agent is told no more than this. Of a longer one it asks for what it needs.
const MOST: usize = 16 * 1024;
/// So much of its complaint is for the log.
const WHY: u64 = 300;
const BOARD: &str = "bin/board";

/// Every line of it as a quotation, for the prompt. `has_started` hears which program it is.
pub async fn of(users: &Users, user: User, env: BTreeMap<String, String>, folder: &Path, has_started: impl FnOnce(Pid)) -> Result<String> {
    let command = Command { program: folder.join(BOARD).display().to_string(), args: vec!["brief".to_owned()], env, folder: folder.to_owned() };
    let Running { input, mut out, mut errors, mut program } = users.start(user, command).await?;
    has_started(program.session());
    drop(input);
    let said = async {
        let (mut said, mut wrong) = (Vec::new(), Vec::new());
        // It may have more to say, which nobody hears.
        let (mut says, mut complains) = ((&mut out).take(MOST as u64 + 1), (&mut errors).take(WHY));
        let (read, _) = tokio::join!(says.read_to_end(&mut said), complains.read_to_end(&mut wrong));
        read?;
        drop((out, errors));
        Ok((program.end().await?, said, wrong))
    };
    let (exit, said, wrong) = timeout(WITHIN, said).await.unwrap_or_else(|_| Err(Refusal::new("ETIMEDOUT", format!("it took more than {} seconds", WITHIN.as_secs()))))?;
    if said.len() > MOST {
        return Err(Refusal::new("EFBIG", format!("it is longer than {} KB", MOST >> 10)));
    }
    if exit != 0 {
        return Err(Refusal::new("failed", format!("it ended with {exit}: {}", String::from_utf8_lossy(&wrong).trim())));
    }
    Ok(quoted(&String::from_utf8_lossy(&said)))
}

/// No line of it can be taken for one of the prompt's own.
fn quoted(said: &str) -> String {
    said.trim().split('\n').map(|line| format!("> {}", line.replace(is_control_or_bidi, " ")).trim_end().to_owned()).collect::<Vec<_>>().join("\n")
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::symlink;

    use super::*;

    #[tokio::test]
    async fn it_is_told_as_a_quotation_or_not_at_all() {
        let folder = tempfile::tempdir().unwrap();
        fs::create_dir(folder.path().join("bin")).unwrap();
        // A shell in its place, which reads what it is to do from the file that it is given: `brief`.
        symlink("/bin/sh", folder.path().join(BOARD)).unwrap();
        let said = async |script: &str| {
            fs::write(folder.path().join("brief"), script).unwrap();
            let env = BTreeMap::from([("PATH".to_owned(), "/usr/bin:/bin".to_owned())]);
            let mut has_started = false;
            let said = of(&Users::together(), User::Quiet, env, folder.path(), |_| has_started = true).await;
            assert!(has_started);
            said.map_err(|refusal| (refusal.code, refusal.message))
        };
        assert_eq!(said("printf '  a  \"A\\rB\"\\n\\nlast\\n'").await.unwrap(), "> a  \"A B\"\n>\n> last");
        assert_eq!(said("echo half; echo no hub >&2; exit 3").await.unwrap_err(), ("failed".to_owned(), "it ended with 3: no hub".to_owned()));
        assert_eq!(said("head -c 40000 /dev/zero").await.unwrap_err().0, "EFBIG");
        assert_eq!(said("echo half; exec sleep 30").await.unwrap_err().0, "ETIMEDOUT");
    }
}
