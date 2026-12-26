//! A file that a tile reads by itself. The script of the tile runs in the workspace, fenced and without an agent, and what
//! it read is proposed to the person, as all that comes from a file is. Nothing here writes into the tile.
//!
//! How it goes is only in memory, for as long as a page may ask for it. After a restart of the hub it is unknown, and the
//! page says that nothing came back.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use schemars::JsonSchema;
use serde::{Deserialize, Deserializer, Serialize, de};
use serde_json::Value;
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Answer, Caller, Refusal, Time, secrets};
use tilee_rules::abilities::Ability;
use tilee_rules::board::TileRef;
use tilee_rules::intake::{Failure, Unsure, refusal};
use tilee_rules::names::TileName;
use tilee_workspaces::{Trigger, Why};

use crate::contents::{Data, unknown_tile};
use crate::proposed::{OPEN, Proposal, Proposer, Read, not_kept, tile_ref};
use crate::{Boards, View};

/// A workspace reads one file after another. So many of an account may wait for that.
const AT_ONCE: usize = 3;
/// How long the way there, those before it and the script itself may take together.
const WITHIN: Duration = Duration::from_secs(6 * 60);
/// How long one that is over is known, and how many of an account are.
const KNOWN: Duration = Duration::from_secs(10 * 60);
const MOST_KNOWN: usize = 20;

/// Where a file is that a tile is to read.
pub enum Source {
    /// It waits at the hub, as its person attached it.
    Attached(Attached),
    /// The workspace has it: a proposal was made from it, and is made again as the tile changed.
    Proposal(i64),
}

/// A file that waits at the hub, as the workspace is told of it.
#[derive(Clone, Debug, Serialize)]
pub struct Attached {
    pub id: String,
    pub name: String,
    pub size: u64,
    #[serde(rename = "type")]
    pub kind: String,
}

/// How it goes with a file that a tile reads.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[schemars(rename = "IntakeReading")]
pub struct Reading {
    id: String,
    tile: TileName,
    /// What the file is called.
    name: String,
    #[serde(flatten)]
    state: State,
}

#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(tag = "state", rename_all = "lowercase")]
enum State {
    Reading,
    /// What it read waits for the person.
    Proposed {
        proposal: i64,
    },
    /// The tile has all of it already.
    Same {
        #[serde(skip_serializing_if = "Option::is_none")]
        unsure: Option<Unsure>,
    },
    /// The script knows no such file, and says so in a sentence: a stranger's text.
    Refused {
        said: String,
    },
    Failed {
        why: Failure,
    },
}

/// What a tile's reader made of a file, as the runner says it. Only the runner knows that it was the script, and no agent.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Made {
    /// The version of the tile that the script was given.
    base: Option<Time>,
    /// Where the workspace keeps it.
    #[serde(deserialize_with = "in_the_file_space")]
    file: String,
    data: Value,
    unsure: Option<Unsure>,
}

/// How it ended, as the runner says it.
#[derive(Debug, Deserialize)]
#[serde(untagged, deny_unknown_fields, expecting = "expected { \"base\", \"file\", \"data\", \"unsure\" }, { \"refuse\" } or { \"failed\" }")]
pub(crate) enum Ended {
    Made(Made),
    Refused { refuse: String },
    Failed { failed: Failure },
}

#[derive(Default)]
pub(crate) struct Readings(Mutex<HashMap<Arc<str>, Vec<Kept>>>);

struct Kept {
    reading: Reading,
    /// Since when it is over.
    over: Option<Time>,
}

impl Boards {
    /// Has a tile of the account read a file by itself. Its pages hear how it went as the event `intake`, and what was read
    /// waits for the person among [what is proposed](Self::proposed). A workspace that sleeps is woken.
    ///
    /// `source` is asked for when the tile is there. 409 `no_reader` when the tile reads no such file, and `intake_busy` when
    /// it has to wait for others.
    pub async fn read_file(&self, account: &Arc<str>, tile: &str, source: impl Future<Output = Answer<Source>>) -> Answer<Reading> {
        let draft = self.board(account, View::Draft).await?;
        let (tile, intake) = match TileName::try_from(tile).ok().and_then(|name| Some((draft.tiles.get(&name)?.manifest.intake.as_ref(), name))) {
            Some((intake, name)) => (name, intake),
            None => return Err(unknown_tile(tile)),
        };
        let id = format!("in_{}", secrets::random::<16>());
        let trigger = Trigger::new("intake").with("id", &id).with("widget", &tile);
        // Its kind is the end of its name. That of a proposal may be cut, and so where it lies says it.
        let (name, is_known, trigger) = match source.await? {
            Source::Attached(file) => (file.name.clone(), intake.is_some_and(|intake| intake.takes(&file.name)), trigger.with("upload", file)),
            Source::Proposal(proposal) => {
                let (from, file) = self.file_of(account, &tile, proposal).await?;
                (from, intake.is_some_and(|intake| intake.takes(&file)), trigger.with("file", file))
            }
        };
        if !is_known {
            return Err(Refusal::conflict("no_reader", "this tile does not read a file of this kind by itself"));
        }
        let trigger = trigger.with("name", &name);
        let reading = Reading { id, tile, name, state: State::Reading };
        self.0.readings.begin(account, reading.clone(), self.0.kit.clock.now())?;
        self.has_read(Arc::clone(account), reading.id.clone(), trigger);
        Ok(reading)
    }

    /// Asks the workspace for it, beside the page, which has its answer already.
    fn has_read(&self, account: Arc<str>, id: String, trigger: Trigger) {
        let work = &self.0.kit.work;
        let (boards, whose, which) = (self.clone(), Arc::clone(&account), id.clone());
        work.begin(async move {
            let workspaces = &boards.0.workspaces;
            workspaces.wake(&whose, Why::Upload).await;
            let why = if workspaces.is_there(&whose) && !workspaces.can(&whose, Ability::Intake) {
                Failure::Fence
            } else if workspaces.tell(&whose, trigger) {
                return;
            } else {
                Failure::Away
            };
            boards.ends(&whose, &which, State::Failed { why });
        });
        let (boards, within) = (self.clone(), self.0.kit.tuning.wait("intake", WITHIN));
        work.stay(async move {
            tokio::time::sleep(within).await;
            boards.ends(&account, &id, State::Failed { why: Failure::Away });
        });
    }

    /// The file that a proposal for this tile was made from, which still waits: what it is called, and where it lies.
    async fn file_of(&self, account: &Arc<str>, tile: &TileName, proposal: i64) -> Answer<(String, String)> {
        let kept = self.0.kit.look(account, move |own| Ok(own.proposal(proposal)?)).await?;
        let (made, _) = kept.filter(|(made, _)| made.state == OPEN && made.tile == **tile).ok_or_else(not_kept)?;
        let read: Read = made.read.ok_or_else(not_kept)?.read()?;
        Ok((made.from, read.file))
    }

    pub(crate) fn reading(&self, account: &str, id: &str) -> Answer<Reading> {
        self.0.readings.get(account, id).ok_or_else(unknown)
    }

    /// The runner says how one ended, whose token `caller` has. When the tile changed meanwhile (409 `changed`) it is not over:
    /// the script reads the file once more, against the tile as it is now.
    pub(crate) async fn was_read(&self, caller: &Caller, id: &str, ended: Ended) -> Answer<()> {
        let account = &caller.account;
        let Some(Reading { tile, name, state: State::Reading, .. }) = self.0.readings.get(account, id) else { return Err(unknown()) };
        let (state, answer) = match ended {
            Ended::Failed { failed } => (State::Failed { why: failed }, Ok(())),
            Ended::Refused { refuse } => (refusal(&refuse.into()).map_or(State::Failed { why: Failure::Script }, |said| State::Refused { said }), Ok(())),
            Ended::Made(made) => {
                let unsure = made.unsure();
                let by = Proposer { run: format!("intake:{id}").into(), routine: None, conversation: "assistant".into() };
                let proposed = async { self.propose(caller, by, made.proposal(tile_ref(&tile)?, name)?).await };
                match proposed.await {
                    Ok(made) => (State::Proposed { proposal: made.id }, Ok(())),
                    Err(refusal) => {
                        let state = match refusal.code() {
                            "changed" => return Err(refusal),
                            "nothing_changes" => State::Same { unsure },
                            "payload_too_large" => State::Failed { why: Failure::Size },
                            _ => State::Failed { why: Failure::Script },
                        };
                        (state, Err(refusal))
                    }
                }
            }
        };
        self.ends(account, id, state);
        answer
    }

    /// It is over, if it was not yet, and its pages hear how.
    fn ends(&self, account: &Arc<str>, id: &str, state: State) {
        if let Some(reading) = self.0.readings.end(account, id, state, self.0.kit.clock.now()) {
            self.0.kit.live.tell(&Topic::Account(Arc::clone(account)), &Event::new("intake", &reading));
        }
    }
}

impl Made {
    /// As it is proposed to the person: for this tile of theirs, and from a file that is called `name`.
    pub fn proposal(self, tile: TileRef, name: String) -> Answer<Proposal> {
        let unsure = self.unsure();
        Ok(Proposal { tile, base: self.base, from: name, data: Data::of(&self.data)?, read: Some(Read { file: self.file, unsure }) })
    }

    /// The names as they can be shown. How many there are the runner says, as it names only the first of them.
    fn unsure(&self) -> Option<Unsure> {
        let Unsure { names, count } = self.unsure.as_ref()?;
        let shown = Unsure::read(Some(&names.as_slice().into())).ok()??;
        Some(Unsure { count: shown.names.len().max(*count), ..shown })
    }
}

impl Readings {
    fn begin(&self, account: &Arc<str>, reading: Reading, now: Time) -> Answer<()> {
        let mut all = self.all();
        all.retain(|_, readings| {
            readings.retain(|kept| kept.over.is_none_or(|over| now < over + KNOWN));
            !readings.is_empty()
        });
        let readings = all.entry(Arc::clone(account)).or_default();
        if readings.iter().filter(|kept| kept.over.is_none()).count() >= AT_ONCE {
            return Err(Refusal::conflict("intake_busy", format!("{AT_ONCE} files are being read already; try again when they are done")));
        }
        if readings.len() >= MOST_KNOWN
            && let Some(oldest) = readings.iter().position(|kept| kept.over.is_some())
        {
            readings.remove(oldest);
        }
        readings.push(Kept { reading, over: None });
        Ok(())
    }

    fn get(&self, account: &str, id: &str) -> Option<Reading> {
        self.all().get(account)?.iter().find(|kept| kept.reading.id == id).map(|kept| kept.reading.clone())
    }

    /// `None` when it was over already.
    fn end(&self, account: &str, id: &str, state: State, now: Time) -> Option<Reading> {
        let mut all = self.all();
        let kept = all.get_mut(account)?.iter_mut().find(|kept| kept.reading.id == id && kept.over.is_none())?;
        kept.over = Some(now);
        kept.reading.state = state;
        Some(kept.reading.clone())
    }

    pub fn forget(&self, account: &str) {
        self.all().remove(account);
    }

    fn all(&self) -> MutexGuard<'_, HashMap<Arc<str>, Vec<Kept>>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn unknown() -> Refusal {
    Refusal::missing("unknown_intake", "this file is no longer being read")
}

fn in_the_file_space<'de, D: Deserializer<'de>>(from: D) -> Result<String, D::Error> {
    let path = String::deserialize(from)?;
    let is_there = path.strip_prefix("/files/").is_some_and(|inside| !inside.is_empty()) && path.len() <= 4096 && !path.contains('\0');
    if is_there { Ok(path) } else { Err(de::Error::custom("file is a path of the file space")) }
}
