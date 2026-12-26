//! The machines that have the server's workspaces: which of them is connected, what each has, and which one a workspace is
//! on or goes to.

use std::cmp::Reverse;
use std::collections::{BTreeMap, HashSet};
use std::time::Duration;

use rusqlite::OptionalExtension as _;
use serde::Deserialize;
use serde_json::Value;
use tilee_kit::live::Line;
use tilee_kit::{Answer, Everyone, Refusal, Time, moment, secrets};
use tilee_rules::addresses::Handle;
use tilee_storage::Text;

use crate::jobs::LEFT_SOMETHING;

/// What one more workspace is counted with on a machine none of whose workspaces has a limit: what a provisioner gives it.
const WORKSPACE: u64 = 1536 << 20;
const WORKSPACES_MAX: usize = 1000;
/// A provisioner that is connected says every 5 minutes what its machine has. One that said nothing for this long counts as
/// gone for whoever cannot see its line.
const SILENT: Duration = Duration::from_secs(15 * 60);

/// What a machine's provisioner says of it, now and then and whenever something changed.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Inventory {
    pub machine: String,
    pub workspaces: Vec<Workspace>,
    capacity: Capacity,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Workspace {
    pub handle: Handle,
    #[serde(rename = "running")]
    pub is_running: bool,
    #[serde(rename = "managed")]
    _is_managed: bool,
    memory: Option<Size>,
    /// When its files go, for one that is removed.
    delete_at: Option<Time>,
    /// Whether the provisioner starts and stops it.
    #[serde(default, rename = "sleep")]
    pub can_sleep: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Capacity {
    max_workspaces: u32,
    workspaces: u32,
    memory_budget: Size,
    memory_committed: Size,
}

/// So many bytes, said as a number or as Docker writes them (`1536m`, `12g`).
#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(try_from = "Said")]
struct Size(u64);

#[derive(Deserialize)]
#[serde(untagged)]
enum Said {
    Bytes(u64),
    Text(String),
}

impl TryFrom<Said> for Size {
    type Error = &'static str;

    fn try_from(said: Said) -> Result<Self, Self::Error> {
        const WRONG: &str = "not a size such as 1536m";
        let text = match said {
            Said::Bytes(bytes) => return Ok(Self(bytes)),
            Said::Text(text) => text,
        };
        let (number, shift) = match text.bytes().last().map(|last| b"bkmgt".iter().position(|unit| *unit == last.to_ascii_lowercase())) {
            Some(Some(unit)) => (&text[..text.len() - 1], 10 * unit),
            _ => (&*text, 0),
        };
        let (whole, part) = number.split_once('.').unwrap_or((number, "0"));
        let is_number = |digits: &str, most| (1..=most).contains(&digits.len()) && digits.bytes().all(|b| b.is_ascii_digit());
        if !is_number(whole, 15) || !is_number(part, 3) {
            return Err(WRONG);
        }
        let thousandths = format!("{whole}{part:0<3}").parse::<u128>().map_err(|_| WRONG)? << shift;
        u64::try_from(thousandths / 1000).map(Self).map_err(|_| WRONG)
    }
}

impl Inventory {
    pub fn read(json: &[u8]) -> Option<Self> {
        serde_json::from_slice(json).ok().filter(|inventory: &Self| inventory.workspaces.len() <= WORKSPACES_MAX)
    }

    fn lists(&self, handle: &str) -> bool {
        self.workspaces.iter().any(|workspace| *workspace.handle == *handle)
    }

    /// How many more workspaces fit, by its places and by its memory.
    fn room(&self) -> i64 {
        let signed = |size: u64| i64::try_from(size).unwrap_or(i64::MAX);
        let Capacity { max_workspaces, workspaces, memory_budget: Size(budget), memory_committed: Size(committed) } = self.capacity;
        let each = self.workspaces.iter().filter_map(|workspace| workspace.memory.map(|Size(bytes)| bytes)).max().filter(|most| *most > 0);
        let by_memory = (signed(budget) - signed(committed)).div_euclid(signed(each.unwrap_or(WORKSPACE)));
        by_memory.min(i64::from(max_workspaces) - i64::from(workspaces))
    }
}

/// What finding the machine of a job needs to know of it.
#[derive(Clone, Copy)]
pub(crate) struct Placed<'a> {
    pub handle: &'a str,
    /// The machine that it was given to last.
    pub machine: Option<&'a str>,
    /// It makes the workspace, so any machine will do if none has a part of it.
    pub is_new: bool,
}

/// The line that a machine's provisioner holds.
#[derive(Clone)]
pub(crate) struct Open {
    /// Which of all lines it is.
    pub place: u64,
    /// The hash of the token that it came with.
    pub token: String,
    pub line: Line,
}

#[derive(Default)]
struct Machine {
    open: Option<Open>,
    inventory: Option<Inventory>,
    /// When it said that, as it is kept.
    said_at: Option<String>,
    /// Its provisioner holds what it is given to start or to stop until somebody lets it go on.
    is_paused: bool,
}

/// The machines by their names. All of it is only used on the directory's thread.
#[derive(Default)]
pub(crate) struct Machines(BTreeMap<String, Machine>);

impl Machines {
    /// Takes in what is kept of the machines: what they said before the hub started, which holds until they say it again,
    /// and what an operator's command, another process, did to them since it was looked last.
    pub fn look(&mut self, everyone: &Everyone<'_>) -> Answer<()> {
        let mut kept = everyone.db().prepare_cached("SELECT machine, token_hash, reported_at FROM provisioners")?;
        let kept = kept.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?.collect::<Result<Vec<(String, String, Option<String>)>, _>>()?;
        for (name, token, said_at) in kept {
            let machine = self.0.entry(name.clone()).or_default();
            if let Some(open) = machine.open.take_if(|open| open.token != token) {
                open.line.end();
            }
            if machine.said_at != said_at {
                let mut said = everyone.db().prepare_cached("SELECT inventory FROM provisioners WHERE machine = ?")?;
                let said: Option<String> = said.query_one([&name], |row| row.get(0))?;
                machine.inventory = said.and_then(|said| Inventory::read(said.as_bytes()));
                machine.said_at = said_at;
            }
        }
        Ok(())
    }

    /// Its provisioner holds this line from now on; the line that is over by that.
    pub fn connected(&mut self, name: &str, open: Open) -> Option<Open> {
        let machine = self.0.entry(name.to_owned()).or_default();
        machine.is_paused = false;
        machine.open.replace(open)
    }

    /// That line is over. `false` when a newer one took its place before.
    pub fn left(&mut self, name: &str, place: u64) -> bool {
        self.0.get_mut(name).is_some_and(|machine| machine.open.take_if(|open| open.place == place).is_some())
    }

    pub fn line(&self, name: &str) -> Option<&Open> {
        self.0.get(name)?.open.as_ref()
    }

    /// Its provisioner said by what it did with a start or a stop whether it holds those now.
    pub fn pauses(&mut self, name: &str, is_paused: bool) {
        if let Some(machine) = self.0.get_mut(name) {
            machine.is_paused = is_paused;
        }
    }

    /// Why nobody would stop this workspace now, if so.
    pub(crate) fn no_stop(&self, everyone: &Everyone<'_>, handle: &str) -> Answer<Option<&'static str>> {
        let Some((name, _)) = self.of(everyone, Placed { handle, machine: None, is_new: false }, &HashSet::new())? else {
            let nobody = self.0.values().all(|machine| machine.open.is_none());
            return Ok(Some(if nobody { "no provisioner is connected" } else { "its machine's provisioner is not connected" }));
        };
        Ok(self.0[&name].is_paused.then_some("the provisioner holds what it is given for its pause"))
    }

    /// When the files go of the workspace of `handle`, which was removed `since` then, if its machine said so.
    pub(crate) fn files_go(&self, handle: &str, since: Time) -> Option<Time> {
        let said_since = |machine: &&Machine| machine.said_at.as_ref().and_then(|at| at.parse::<Time>().ok()).is_some_and(|at| at >= since);
        let said = self.0.values().filter(said_since).filter_map(|machine| machine.inventory.as_ref());
        said.flat_map(|inventory| &inventory.workspaces).filter(|workspace| *workspace.handle == *handle).find_map(|workspace| workspace.delete_at)
    }

    /// What each machine said last that it has.
    pub fn workspaces(&self) -> impl Iterator<Item = (&str, &Workspace)> {
        self.0.iter().flat_map(|(name, machine)| machine.inventory.iter().flat_map(|inventory| &inventory.workspaces).map(|workspace| (name.as_str(), workspace)))
    }

    /// Takes what a machine says it has; `said` is that as it was sent.
    pub fn has(&mut self, everyone: &Everyone<'_>, inventory: Inventory, said: &str) -> Answer<()> {
        let now = everyone.now().to_string();
        everyone.db().prepare_cached("UPDATE provisioners SET inventory = ?, reported_at = ? WHERE machine = ?")?.execute((said, &now, &inventory.machine))?;
        let machine = self.0.entry(inventory.machine.clone()).or_default();
        (machine.inventory, machine.said_at) = (Some(inventory), Some(now));
        Ok(())
    }

    /// The machine that a job goes to, with its line: the one that has the workspace, or a part of it, and no other, as
    /// that would find nothing there to stop or to remove. A workspace that no machine has goes to the one with the most
    /// room, but none of `without`. `None` while there is none, or it is away.
    pub fn of(&self, everyone: &Everyone<'_>, job: Placed<'_>, without: &HashSet<String>) -> Answer<Option<(String, Open)>> {
        let with_line = |name: &str| self.line(name).map(|open| (name.to_owned(), open.clone()));
        if let Some(home) = self.home(everyone, job)? {
            return Ok(with_line(home));
        }
        let mut best = None;
        for (name, open) in self.0.iter().filter_map(|(name, machine)| Some((name, machine.open.as_ref()?))).filter(|(name, _)| !without.contains(*name)) {
            let room = if job.is_new { self.room(everyone, name)? } else { 0 };
            // Of two with as much, the one that is there for longer.
            best = best.max(Some((room, Reverse(open.place), name)));
        }
        Ok(best.and_then(|(_, _, name)| with_line(name)))
    }

    /// The machine that has a job's workspace, or a part of it, if one is known to. One that is away and never said what it
    /// has, or whose word was forgotten, has none.
    fn home(&self, everyone: &Everyone<'_>, job: Placed<'_>) -> Answer<Option<&str>> {
        let there = |name: &str| self.0.get_key_value(name).filter(|(_, machine)| machine.open.is_some() || machine.inventory.is_some());
        let lists = |machine: &Machine| machine.inventory.as_ref().is_some_and(|inventory| inventory.lists(job.handle));
        let last = job.machine.and_then(there);
        let listing = last.filter(|(_, machine)| lists(machine)).or_else(|| self.0.iter().find(|(_, machine)| lists(machine)));
        if let Some((name, _)) = listing.or(last) {
            return Ok(Some(name));
        }
        // Where its last create did something, whether or not that ended well.
        let made = format!("SELECT machine FROM workspace_jobs WHERE handle = ? AND type = 'create' AND ({LEFT_SOMETHING}) ORDER BY created_at DESC, rowid DESC LIMIT 1");
        let mut made = everyone.db().prepare_cached(&made)?;
        let made: Option<Option<String>> = made.query_one([job.handle], |row| row.get(0)).optional()?;
        Ok(made.flatten().and_then(|name| there(&name)).map(|(name, _)| name.as_str()))
    }

    pub fn names(&self) -> impl Iterator<Item = &str> {
        self.0.keys().map(String::as_str)
    }

    /// How many more workspaces fit on it, without those that it was given to make and does not count itself yet.
    pub fn room(&self, everyone: &Everyone<'_>, name: &str) -> Answer<i64> {
        let mut coming = everyone.db().prepare_cached("SELECT handle FROM workspace_jobs WHERE machine = ? AND type = 'create' AND state IN ('sent', 'accepted', 'held')")?;
        let coming = coming.query_map([name], |row| row.get(0))?.collect::<Result<Vec<String>, _>>()?;
        let inventory = self.0.get(name).and_then(|machine| machine.inventory.as_ref());
        let coming = coming.iter().filter(|handle| !inventory.is_some_and(|inventory| inventory.lists(handle))).count();
        Ok(inventory.map_or(0, Inventory::room) - i64::try_from(coming).unwrap_or(i64::MAX))
    }
}

/// The machine whose provisioner has the token with this hash.
pub(crate) fn with_token(everyone: &Everyone<'_>, hash: &str) -> Answer<Option<String>> {
    Ok(everyone.db().prepare_cached("SELECT machine FROM provisioners WHERE token_hash = ?")?.query_one([hash], |row| row.get(0)).optional()?)
}

/// A machine as it is kept, for whoever runs the server.
pub(crate) struct Kept {
    pub name: String,
    /// When its provisioner got the token that it has.
    pub let_in_at: String,
    /// What it said last, if that is known, and when.
    pub said: Option<Value>,
    pub said_at: Option<String>,
}

impl Kept {
    pub fn all(everyone: &Everyone<'_>) -> Answer<Vec<Self>> {
        let mut all = everyone.db().prepare("SELECT machine, created_at, inventory, reported_at FROM provisioners ORDER BY machine")?;
        let all = all.query_map([], |row| {
            let said = row.get::<_, Option<String>>(2)?.map(|said| serde_json::from_str(&said).unwrap_or_default());
            Ok(Self { name: row.get(0)?, let_in_at: row.get(1)?, said, said_at: row.get(3)? })
        })?;
        Ok(all.collect::<Result<_, _>>()?)
    }

    /// How many workspaces it said that it has.
    pub fn workspaces(&self) -> usize {
        self.said.as_ref().and_then(|said| said["workspaces"].as_array()).map_or(0, Vec::len)
    }
}

/// Makes a token for the provisioner of a machine of this name, in the place of the one it has.
pub(crate) fn make_token(everyone: &Everyone<'_>, name: &str) -> Answer<String> {
    let token = format!("bp_{}", secrets::random_secret());
    let mut keep = everyone.db().prepare_cached(
        "INSERT INTO provisioners (machine, token_hash, created_at) VALUES (?, ?, ?)
         ON CONFLICT (machine) DO UPDATE SET token_hash = excluded.token_hash, created_at = excluded.created_at",
    )?;
    keep.execute((name, secrets::hash(&token), Text(everyone.now())))?;
    Ok(token)
}

/// Forgets what a machine said that is gone for good, so that nothing waits for it any more; what that was.
pub(crate) fn forget(everyone: &Everyone<'_>, name: &str) -> Answer<Kept> {
    let kept = Kept::all(everyone)?.into_iter().find(|machine| machine.name == name);
    let kept = kept.ok_or_else(|| Refusal::missing("unknown_machine", format!("no provisioner of the machine \"{name}\" has a token here (see: jobs)")))?;
    if kept.said.is_none() {
        return Err(Refusal::conflict("nothing_said", format!("the machine \"{name}\" holds no inventory: nothing to forget")));
    }
    if is_recent(everyone, kept.said_at.as_deref()) {
        let why = format!(
            "the provisioner of the machine \"{name}\" reported {}, so it counts as connected: stop it first, and try again once {} minutes have passed without a report",
            moment(kept.said_at.as_deref()),
            SILENT.as_secs() / 60
        );
        return Err(Refusal::conflict("machine_connected", why));
    }
    everyone.db().execute("UPDATE provisioners SET inventory = NULL, reported_at = NULL WHERE machine = ?", [name])?;
    Ok(kept)
}

/// Whether a provisioner that said something last then counts as connected for whoever cannot see its line.
pub(crate) fn is_recent(everyone: &Everyone<'_>, said_at: Option<&str>) -> bool {
    said_at.and_then(|at| at.parse::<Time>().ok()).is_some_and(|at| everyone.now() < at + SILENT)
}

pub(crate) fn is_name(name: &str) -> bool {
    let is_first = |byte: u8| byte.is_ascii_lowercase() || byte.is_ascii_digit();
    name.len() <= 40 && name.bytes().next().is_some_and(is_first) && name.bytes().all(|byte| is_first(byte) || matches!(byte, b'_' | b'-'))
}

/// Whether the hub had the workspace of `handle` made on this machine, by what the hub itself knows. A machine's own word
/// does not count, as with that it could ask for anybody's workspace.
pub(crate) fn made(everyone: &Everyone<'_>, name: &str, handle: &str) -> Answer<bool> {
    let mut made =
        everyone.db().prepare_cached("SELECT machine FROM workspace_jobs WHERE handle = ? AND type = 'create' AND state = 'done' ORDER BY created_at DESC, rowid DESC LIMIT 1")?;
    let made: Option<Option<String>> = made.query_one([handle], |row| row.get(0)).optional()?;
    Ok(made.flatten().is_some_and(|made| made == name))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn size(said: Value) -> Option<u64> {
        serde_json::from_value(said).ok().map(|Size(bytes)| bytes)
    }

    #[test]
    fn sizes_are_numbers_or_as_docker_writes_them() {
        for (said, bytes) in [(json!(5), 5), (json!("7"), 7), (json!("7b"), 7), (json!("1536m"), 1536 << 20), (json!("1.5G"), 3 << 29), (json!("0"), 0)] {
            assert_eq!(size(said), Some(bytes));
        }
        for wrong in [json!(-1), json!(1.5), json!(""), json!("m"), json!("1.5000g"), json!("1.g"), json!("5x"), json!(" 5"), json!("999999999999999t"), json!(null)] {
            assert_eq!(size(wrong.clone()), None, "{wrong}");
        }
    }

    #[test]
    fn room_is_what_places_and_memory_leave() {
        let room = |capacity: Value, workspaces: Value| {
            Inventory::read(json!({ "machine": "main", "workspaces": workspaces, "capacity": capacity }).to_string().as_bytes()).unwrap().room()
        };
        let capacity = |max: u32, memory: &str| json!({ "maxWorkspaces": max, "workspaces": 1, "memoryBudget": memory, "memoryCommitted": "1g" });
        let one = |memory: Value| json!([{ "handle": "anna", "running": true, "managed": true, "memory": memory, "deleteAt": null }]);
        assert_eq!(room(capacity(8, "1t"), json!([])), 7);
        assert_eq!(room(capacity(8, "4g"), json!([])), 2, "each is counted with 1.5 GB");
        assert_eq!(room(capacity(8, "4g"), one(json!("3g"))), 1, "or with what the largest has");
        assert_eq!(room(capacity(8, "4g"), one(json!(0))), 2);
        assert_eq!(room(capacity(0, "1g"), json!([])), -1);
    }
}
