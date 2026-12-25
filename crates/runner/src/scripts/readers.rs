//! A tile's own reader of a file (`intake` in its `widget.json`), which makes the tile's new contents of it without AI.
//!
//! What it read goes to the hub, which proposes it to the person; nothing here writes a tile. A file comes from the page,
//! which names one that the hub has or one of the file space, or from a run that names one there. Either way the hub hears
//! it with the workspace's own token: that the tile's script read the file, and what it was not sure of, are the runner's
//! word and not an agent's.
//!
//! The script runs in a helper of the image, as a user that reaches nothing but its tile and that one file. The log has
//! nothing of what was in the file, nor of what the script made of it.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use axum::http::header::CONTENT_TYPE;
use axum::http::{HeaderMap, HeaderValue, Method};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_log::Log;
use tilee_rules::intake::{Answer as Printed, Failure, SECONDS, Unsure};
use tilee_rules::names::TileName;
use tilee_rules::text::first;
use tilee_workspace::fenced::{Ended, Reading};
use tilee_workspace::request;
use tokio::sync::{Mutex, Semaphore};
use tokio::time::Instant;

use super::declared;
use crate::agents::Stop;
use crate::hub::{Hub, HubFailure, Id, Passed};
use crate::person::Person;
use crate::repo::Repository;
use crate::triggers::{Answer, Kinds};
use crate::uploads::{Upload, Uploads};
use crate::users::{Command, User, Users};

const HELPER: &str = "/opt/board/runner/exec/board-intake";
/// What the helper has beyond the script's time, to end what is left of it and to answer.
const GRACE: Duration = Duration::from_secs(20);
/// So many files at once: one is read, and the others wait.
const FILES: usize = 4;
/// A tile that changed while its file was read is read against once more, so often.
const TRIES: usize = 3;
const PATH_MAX: usize = 4096;
const WITHIN: Duration = Duration::from_secs(30);
/// How much a run is told of what a script said was wrong.
const TAIL: usize = 2000;

/// What of the runner it needs.
pub struct Parts {
    pub repository: Arc<Repository>,
    pub users: Users,
    pub uploads: Uploads,
    pub person: Person,
    pub hub: Hub,
    pub log: Log,
}

/// A copy of it is the same one.
#[derive(Clone)]
pub struct Readers(Arc<Inner>);

struct Inner {
    parts: Parts,
    files: Semaphore,
    /// The helper ends every process of its user, so one file is read at a time.
    turn: Mutex<()>,
}

/// What a reader made of a file, for the hub.
#[derive(Serialize)]
struct Made {
    /// The contents that it knew are from then.
    base: Option<String>,
    data: Value,
    unsure: Option<Unsure>,
}

/// Why nothing is proposed.
#[derive(Debug)]
pub enum NotProposed {
    /// The reader knows no such file, and says so.
    Refused(String),
    /// Nothing came of it: why, a sentence for whoever builds the tile, and the end of what the script said was wrong.
    Failed(Failure, String, String),
    Hub(HubFailure),
}

fn failed(why: Failure, said: impl Into<String>) -> NotProposed {
    NotProposed::Failed(why, said.into(), String::new())
}

impl From<request::Failure> for NotProposed {
    fn from(request::Failure { code, message, .. }: request::Failure) -> Self {
        let why = match &*code {
            "no_landlock" | "wrong_user" => Failure::Fence,
            "link" | "no_file" | "too_large" => Failure::File,
            // The rest is the script's, such as a first line that names a program which is not there.
            _ => Failure::Script,
        };
        failed(why, first(&message, 300))
    }
}

/// Whether this is a file of the file space by its whole path, with nothing in it that leads elsewhere.
pub fn is_in_files(path: &str) -> bool {
    let is_part = |part: &str| !["", ".", ".."].contains(&part);
    path.len() <= PATH_MAX && !path.contains('\0') && path.strip_prefix("/files/").is_some_and(|below| below.split('/').all(is_part))
}

/// Its last part.
fn name_of(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

impl Readers {
    pub fn new(parts: Parts) -> Self {
        Self(Arc::new(Inner { parts, files: Semaphore::new(FILES), turn: Mutex::default() }))
    }

    /// The person hands a file to a tile.
    pub fn answer(&self, kinds: &mut Kinds) {
        #[derive(Deserialize)]
        struct Intake {
            #[serde(rename = "widget")]
            tile: TileName,
            name: String,
            /// The hub has it, or it is in the file space already.
            upload: Option<Upload>,
            file: Option<String>,
        }
        let this = self.clone();
        kinds.add_answering("intake", move |id, Intake { tile, name, upload, file }: Intake| {
            let this = this.clone();
            async move {
                let said = match this.read_for_person(&id, &tile, &name, upload, file).await {
                    Ok(answer) => return answer.refused_with().map_or_else(Answer::yes, Answer::failed),
                    Err(NotProposed::Refused(why)) => json!({ "refuse": why }),
                    Err(NotProposed::Failed(why, ..)) => json!({ "failed": why }),
                    Err(NotProposed::Hub(failure)) => return Answer::failed(failure.to_string()),
                };
                match this.0.parts.hub.post(&path_of(&id), &said).await {
                    Ok(()) => Answer::yes(),
                    Err(failure) => Answer::failed(failure.to_string()),
                }
            }
        });
    }

    async fn read_for_person(&self, id: &Id, tile: &TileName, name: &str, upload: Option<Upload>, file: Option<String>) -> Result<Passed, NotProposed> {
        let file = match upload {
            Some(upload) => self.0.parts.uploads.bring_one(("intake", id), &upload, &Stop::new()).await.ok(),
            None => file.filter(|file| is_in_files(file)),
        };
        let file = file.ok_or_else(|| failed(Failure::File, "the file is not in the file space"))?;
        self.propose(tile, &file, name, &path_of(id), json!({ "file": file })).await.map(|(answer, _)| answer)
    }

    /// Has a tile's reader read a file for a run, which proposes what it makes of it: the hub's answer, and all that the
    /// reader was not sure of, for an assistant that asks the person.
    pub async fn read_for_run(&self, run: &Id, tile: &TileName, file: &str) -> Result<(Passed, Option<Unsure>), NotProposed> {
        let name = name_of(file);
        self.propose(tile, file, name, &format!("/api/workspace/runs/{run}/intake"), json!({ "widget": tile, "file": file, "from": name })).await
    }

    async fn propose(&self, tile: &TileName, file: &str, name: &str, path: &str, with: Value) -> Result<(Passed, Option<Unsure>), NotProposed> {
        let begun = Instant::now();
        let proposed = self.read_and_send(tile, file, name, path, with).await;
        let how = match &proposed {
            Ok((answer, _)) => answer.refused_with().unwrap_or_else(|| "proposed".to_owned()),
            Err(NotProposed::Refused(_)) => "refused".to_owned(),
            Err(NotProposed::Failed(why, ..)) => why.to_string(),
            Err(NotProposed::Hub(failure)) => failure.to_string(),
        };
        self.0.parts.log.info("intake.read", &[("widget", tile), ("how", &how), ("ms", &begun.elapsed().as_millis())]);
        proposed
    }

    async fn read_and_send(&self, tile: &TileName, file: &str, name: &str, path: &str, with: Value) -> Result<(Passed, Option<Unsure>), NotProposed> {
        #[derive(Serialize)]
        struct Proposal<'a> {
            #[serde(flatten)]
            with: &'a Value,
            #[serde(flatten)]
            made: &'a Made,
        }
        let busy = |_| failed(Failure::Busy, format!("{FILES} files are being read or wait already; try again when they are done"));
        let _file = self.0.files.try_acquire().map_err(busy)?;
        let _turn = self.0.turn.lock().await;
        for _ in 0..TRIES {
            let made = self.read(tile, file, name).await?;
            let body = serde_json::to_vec(&Proposal { with: &with, made: &made }).unwrap_or_default();
            let json = HeaderMap::from_iter([(CONTENT_TYPE, HeaderValue::from_static("application/json"))]);
            let answer = self.0.parts.hub.pass_on(Method::POST, path, json, body, WITHIN).await.map_err(NotProposed::Hub)?;
            if answer.refused_with().as_deref() != Some("changed") {
                return Ok((answer, made.unsure));
            }
        }
        Err(failed(Failure::Changed, "the tile changed again and again while its file was read; try again"))
    }

    /// Runs the tile's script for a file, against what is in the tile now.
    async fn read(&self, tile: &TileName, file: &str, name: &str) -> Result<Made, NotProposed> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Now {
            data: Value,
            updated_at: Option<String>,
        }
        let Parts { repository, users, person, hub, .. } = &self.0.parts;
        if !users.are_apart() {
            return Err(failed(Failure::Fence, "this workspace has no fenced user for a tile's reader, so it runs none; it needs an update by the administrator"));
        }
        let (script, reads) = declared::reading(repository, tile).await.map_err(|why| failed(Failure::Script, why))?;
        if !reads.takes(name_of(file)) {
            let ends = reads.files.iter().map(|end| format!(".{end}")).collect::<Vec<_>>().join(", ");
            return Err(failed(Failure::File, format!("{tile} reads {ends}, and the file has another ending")));
        }
        let now = hub.get(&format!("/api/data/{tile}")).await;
        let Now { data, updated_at } = now.map_err(|_| failed(Failure::Away, "the tile's contents could not be read from the hub; try again"))?;

        let env = [("PATH", "/usr/local/bin:/usr/bin:/bin"), ("LANG", "C.UTF-8")].map(|(name, value)| (name.to_owned(), value.to_owned()));
        let reading = Reading {
            tile: tile.clone(),
            script: script.program.strip_prefix(repository.tile(tile)).unwrap_or(&script.program).to_owned(),
            args: script.args,
            file: file.to_owned(),
            input: [("name".to_owned(), name.into()), ("data".to_owned(), data)].into_iter().collect(),
            env: env.iter().cloned().chain(person.variables()).collect(),
            limit: SECONDS,
        };
        let [path, _] = env;
        let helper = Command { program: HELPER.to_owned(), args: Vec::new(), env: [path].into(), folder: Path::new("/").to_owned() };
        let ended: Ended = users.ask_helper(User::Reader, helper, &reading, Duration::from_secs(SECONDS) + GRACE).await?;

        let failed = |why, said: String| {
            let tail = ended.stderr_tail.trim();
            NotProposed::Failed(why, said, tail[tail.ceil_char_boundary(tail.len().saturating_sub(TAIL))..].to_owned())
        };
        match (&ended.signal, ended.exit) {
            _ if ended.timed_out => return Err(failed(Failure::Time, format!("the script did not end within {SECONDS} seconds"))),
            _ if ended.cut => return Err(failed(Failure::Size, "the script printed more than 1 MB".to_owned())),
            (Some(signal), _) => return Err(failed(Failure::Script, format!("the script was ended by {signal}"))),
            (None, Some(0)) => {}
            (None, exit) => return Err(failed(Failure::Script, format!("the script ended with {}", exit.unwrap_or_default()))),
        }
        match Printed::read(&ended.stdout).map_err(|problem| failed(Failure::Script, problem))? {
            Printed::Read { data, unsure } => Ok(Made { base: updated_at, data, unsure }),
            Printed::Refused(why) => Err(NotProposed::Refused(why)),
        }
    }
}

fn path_of(id: &Id) -> String {
    format!("/api/workspace/intakes/{id}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_is_named_by_its_whole_path() {
        for path in ["/files/a.csv", "/files/uploads/2026-01-31/Plan 1.xlsx", "/files/..a/b"] {
            assert!(is_in_files(path), "{path}");
        }
        for path in [
            "",
            "/files",
            "/files/",
            "files/a",
            "/file/a",
            "/files/../workspace/a",
            "/files//a",
            "/files/./a",
            "/files/a/",
            "/files/a\0b",
            &format!("/files/{}", "a".repeat(PATH_MAX)),
        ] {
            assert!(!is_in_files(path), "{path}");
        }
        assert_eq!(name_of("/files/uploads/plan.xlsx"), "plan.xlsx");
    }
}
