//! The administrator's commands, as `docker exec board-provisioner board-provisioner <command>` runs them: their words,
//! and how a command reaches the provisioner that runs.
//!
//! That one listens on nothing. A command is a file in a folder of its state, which only its user and root can open, and
//! the answer is a file beside it.

use std::fs::DirBuilder;
use std::io::{self, Read};
use std::os::unix::fs::DirBuilderExt as _;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use anyhow::{Context as _, Result};
use serde::{Deserialize, Serialize};
use tilee_disk::{names, regular_file, remove, remove_if_older, replace_synced};
use tilee_rules::addresses::Handle;
use tilee_rules::provisioning::JobId;

use crate::administrator::stored_status;
use crate::hub::{ask_hub, read_token, store_token};
use crate::settings::Settings;
use crate::state::State;

/// How long a command waits for its answer.
const PATIENCE: Duration = Duration::from_secs(15);
/// What nobody fetched in this time nobody waits for any more.
const LEFT_BEHIND: Duration = Duration::from_secs(5 * 60);

const USAGE: &str = "Usage: docker exec board-provisioner board-provisioner <command>

  status                      what the provisioner does now: the connection to the hub, the jobs
                              that run, wait or are held and what each waits for, the day's
                              counts, the workspaces it manages, the volumes waiting to be
                              deleted, and the last 200 removals and deletions
  adopt <handle>              treat a workspace made by hand as managed: a remove job may then
                              remove it (it is never made again by a create job); the adoption
                              is of its container now and ends once that one is gone or replaced
  release-ownership <handle>  no longer treat that workspace as managed (also one this provisioner
                              made); a remove job is then refused for it
  keep <handle>               cancel the pending deletion of that workspace's volumes
  release <job>               give a held job a place as soon as one is free, past the day's
                              limit and a pause, for that one place (never a removal while
                              PROVISION_REMOVE is off)
  cancel <job>                end a job that waits or is held, without running it
  pause                       give no job a place: every job that waits is held, also one that
                              waits for the hub to write it again; a job whose acceptance is on
                              its way, and jobs that run, go on
  resume                      give places again, within the day's limits
  allow-sleep <handle>        let the hub have that workspace stopped while nobody needs it and
                              started again: for one made by hand, or one this
                              provisioner made after forbid-sleep; needs PROVISION_SLEEP=on
  forbid-sleep <handle>       never stop or start that workspace, also one this provisioner made";

#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(tag = "command", content = "arg", rename_all = "kebab-case")]
pub(crate) enum Command {
    Status,
    Adopt(Handle),
    ReleaseOwnership(Handle),
    Keep(Handle),
    Release(JobId),
    Cancel(JobId),
    Pause,
    Resume,
    AllowSleep(Handle),
    ForbidSleep(Handle),
}

/// What a command answers, or why it did nothing.
pub(crate) type Said = Result<String, String>;

impl Command {
    /// The words of a command line. An error is what the administrator reads.
    fn read(words: &[&str]) -> Result<Self, String> {
        let Some((&name, arguments)) = words.split_first() else { return Err(USAGE.into()) };
        let shown = |text: &str| text.chars().take(60).collect::<String>();
        let handle = || match arguments.first() {
            None => Err(format!("{name} needs a handle")),
            Some(&handle) => Handle::try_from(handle).map_err(|_| format!("\"{}\" is not a handle", shown(handle))),
        };
        let job = || match arguments.first() {
            None => Err(format!("{name} needs a job id (pj_...)")),
            Some(&job) => JobId::try_from(job).map_err(|_| format!("\"{}\" is not a job id (pj_ and 22 url-safe characters)", shown(job))),
        };
        let command = match name {
            "status" => Self::Status,
            "adopt" => Self::Adopt(handle()?),
            "release-ownership" => Self::ReleaseOwnership(handle()?),
            "keep" => Self::Keep(handle()?),
            "release" => Self::Release(job()?),
            "cancel" => Self::Cancel(job()?),
            "pause" => Self::Pause,
            "resume" => Self::Resume,
            "allow-sleep" => Self::AllowSleep(handle()?),
            "forbid-sleep" => Self::ForbidSleep(handle()?),
            _ => return Err(USAGE.into()),
        };
        let takes = usize::from(!matches!(command, Self::Status | Self::Pause | Self::Resume));
        if arguments.len() > takes {
            return Err(format!("{name}: too many arguments\n\n{USAGE}"));
        }
        Ok(command)
    }
}

/// How a run of the program that is not the provisioner itself ended.
#[derive(Default, Debug)]
pub struct Ended {
    pub out: String,
    pub err: String,
    pub code: u8,
}

impl Ended {
    fn well(out: impl Into<String>) -> Self {
        Self { out: out.into(), ..Self::default() }
    }

    fn badly(code: u8, err: impl Into<String>) -> Self {
        Self { err: err.into(), code, ..Self::default() }
    }
}

/// Carries out one of the program's commands but `run`. `input` is its standard input, for a token.
pub async fn run_command(words: &[&str], settings: &Settings, input: &mut dyn Read) -> Ended {
    match words {
        ["help" | "--help" | "-h", ..] => Ended::well(USAGE),
        // For scripts/start-provisioner. Neither writes the token anywhere else.
        ["store-token"] => {
            let mut text = String::new();
            _ = input.take(4096).read_to_string(&mut text);
            let Ok(token) = text.trim().try_into() else {
                return Ended::badly(1, "board-provisioner store-token: standard input holds no provisioner token (bp_ and 43 url-safe characters)");
            };
            match store_token(&settings.token_file, &token) {
                Ok(()) => Ended { err: format!("board-provisioner store-token: stored in {}", settings.token_file.display()), ..Ended::default() },
                Err(error) => Ended::badly(1, format!("board-provisioner store-token: {error:#}")),
            }
        }
        ["token-check"] => match read_token(&settings.token_file) {
            Ok(_) => Ended::default(),
            Err(error) => Ended::badly(1, format!("board-provisioner token-check: {error:#}")),
        },
        // For the scripts of a machine that has no hub.
        ["hub-admin", arguments @ ..] if !arguments.is_empty() => match ask_hub(settings, arguments).await {
            Ok(Some(answer)) => Ended { out: answer.out.join("\n"), err: answer.err.join("\n"), code: answer.code },
            Ok(None) => Ended::badly(1, "board-provisioner hub-admin: the hub gave no answer to this; is it the same version?"),
            Err(error) => Ended::badly(1, format!("board-provisioner: {error:#}")),
        },
        words => match Command::read(words) {
            Err(usage) => Ended::badly(2, usage),
            Ok(command) => match ask(settings, &command).await {
                Ok(Some(Ok(said))) => Ended::well(said),
                Ok(Some(Err(said))) => Ended::badly(1, said),
                Ok(None) => nobody_answers(&command, settings),
                Err(error) => Ended::badly(1, format!("board-provisioner: {error:#}")),
            },
        },
    }
}

fn nobody_answers(command: &Command, settings: &Settings) -> Ended {
    let mut ended = Ended::badly(1, "board-provisioner: the provisioner does not answer (is it running? docker logs board-provisioner)");
    if *command == Command::Status {
        match State::read(&settings.state_dir) {
            Ok(state) => ended.out = stored_status(&state, SystemTime::now().into()),
            Err(error) => ended.err += &format!("\nboard-provisioner: its state cannot be read either: {error:#}"),
        }
    }
    ended
}

/// The folder of requests and answers, made if it is not there. Nobody but this user and root can open it.
pub(crate) fn folder(settings: &Settings) -> io::Result<PathBuf> {
    let folder = settings.state_dir.join("commands");
    DirBuilder::new().recursive(true).mode(0o700).create(&folder)?;
    Ok(folder)
}

/// Hands a command to the provisioner that runs. None when it does not answer in time.
async fn ask(settings: &Settings, command: &Command) -> Result<Option<Said>> {
    let folder = folder(settings).with_context(|| format!("the state folder {} cannot be used", settings.state_dir.display()))?;
    let mut number = [0; 16];
    aws_lc_rs::rand::fill(&mut number).context("there is no random number")?;
    let name = format!("{:032x}", u128::from_be_bytes(number));
    let (request, answer) = (folder.join(format!("{name}.json")), folder.join(format!("{name}.answer")));
    // The provisioner reads it also when root wrote it.
    replace_synced(&request, &serde_json::to_vec(command)?, 0o644).with_context(|| format!("{} cannot be written", folder.display()))?;
    let answered = async {
        loop {
            if let Ok(text) = std::fs::read(&answer) {
                return serde_json::from_slice(&text);
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    };
    let answered = tokio::time::timeout(PATIENCE, answered).await;
    remove(&request)?;
    remove(&answer)?;
    Ok(answered.ok().transpose()?)
}

/// A command that waits for its answer.
pub(crate) struct Asked {
    pub command: Command,
    answer: PathBuf,
}

impl Asked {
    pub fn answer(self, said: &Said) -> Result<()> {
        Ok(replace_synced(&self.answer, &serde_json::to_vec(said)?, 0o644)?)
    }

    /// Takes the next command from the folder. One whose administrator waits no more is not there any more either.
    pub fn next(folder: &Path) -> Result<Option<Self>> {
        for name in names(folder)? {
            let file = folder.join(&name);
            let Some(number) = name.strip_suffix(".json") else {
                remove_if_older(&file, SystemTime::now() - LEFT_BEHIND)?;
                continue;
            };
            let text = regular_file(folder, &name).filter(|(_, meta)| meta.len() <= 4096).and_then(|(file, _)| std::fs::read(file).ok());
            remove(&file)?;
            let answer = folder.join(format!("{number}.answer"));
            match text.and_then(|text| serde_json::from_slice(&text).ok()) {
                Some(command) => return Ok(Some(Self { command, answer })),
                None => replace_synced(&answer, &serde_json::to_vec(&Said::Err("not a request of board-provisioner".into()))?, 0o644)?,
            }
        }
        Ok(None)
    }
}
