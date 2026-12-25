//! What outlives the program: the file `state.json`, its form and what it is counted by.
//!
//! It has the day's counts, the jobs that are held, every job that ever ran, those that the hub accepted and has not
//! heard the end of, whose volumes are deleted when, what the administrator said about workspaces, and the last
//! removals. Nothing that a hub sends can push anything out of it: a list grows with what ran, which the limits
//! bound, or by the administrator, and shrinks by age. It never has a token.
//!
//! A file that is not in this form stops the start. To take it for an empty one would forget the day's counts.

use std::fmt;
use std::io;
use std::path::Path;
use std::time::Duration;

use anyhow::{Context as _, Result, bail};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_clock::Time;
use tilee_rules::addresses::Handle;
use tilee_rules::provisioning::{Code, End, Job, JobId, Kind};

use crate::machine::DockerId;

pub(crate) const HOUR: Duration = Duration::from_secs(60 * 60);
pub(crate) const DAY: Duration = Duration::from_secs(24 * 60 * 60);

const VERSION: u32 = 5;

/// The removals and deletions that are kept.
pub(crate) const TAKEN_KEPT: usize = 200;
/// The starts and stops that `status` tells of, whatever their age, so that the night's are there the next morning.
const SLEEP_TOLD: usize = 200;
/// The jobs that `status` tells of.
const RECENT_KEPT: usize = 300;
/// The jobs that ran, so that an id is never another job's: at the limits as they are when nobody sets them, more than
/// 20 years of them.
const RAN_KEPT: usize = 100_000;

/// Of each kind for one workspace, this many starts and stops get a place in an hour, whether they come to anything or
/// not, and this many in all: no hub can make the provisioner ask Docker without end.
const PLACES_PER_HOUR: usize = 12;
const PLACES_PER_HOUR_IN_ALL: usize = 600;

/// Which entries a list may lose: the oldest beyond a number.
fn keep_last<T>(list: &mut Vec<T>, most: usize) {
    list.drain(..list.len().saturating_sub(most));
}

#[derive(Serialize, Deserialize)]
pub(crate) struct State {
    version: u32,
    pub paused: bool,
    /// The creates and removes of the last 24 hours, which the day's limits count.
    window: Vec<Counted>,
    pub held: Vec<Held>,
    pub deletions: Vec<Deletion>,
    /// Workspaces made by hand that a remove job may remove.
    pub adopted: Vec<Adoption>,
    /// Workspaces of this provisioner that count as made by hand.
    pub released: Vec<Handle>,
    pub recent: Vec<Recent>,
    pub accepted: Vec<Accepted>,
    /// Every create and remove that ran, by its id.
    ran: Vec<Ran>,
    pub taken: Vec<Taken>,
    pub sleep: Sleep,
}

#[derive(Serialize, Deserialize)]
struct Counted {
    #[serde(flatten)]
    job: Job,
    /// When it got its place, or when it came, while it waits for one.
    #[serde(with = "ms")]
    at: Time,
    runs: u32,
}

#[derive(Serialize, Deserialize)]
struct Ran {
    #[serde(flatten)]
    job: Job,
    #[serde(with = "ms")]
    at: Time,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Why {
    /// The day's limit.
    Window,
    Pause,
}

impl fmt::Display for Why {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.serialize(f)
    }
}

#[derive(Serialize, Deserialize)]
pub(crate) struct Held {
    #[serde(flatten)]
    pub job: Job,
    #[serde(with = "ms")]
    pub since: Time,
    pub reason: Why,
}

/// The volumes of a removed workspace, and when they are deleted.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Deletion {
    pub handle: Handle,
    pub volumes: Vec<Volume>,
    #[serde(with = "ms")]
    pub removed_at: Time,
    #[serde(with = "ms")]
    pub delete_at: Time,
    /// The job that removed the workspace.
    pub job: JobId,
}

/// A volume as it was when its workspace was removed. One that was made anew under its name since is another one, which
/// only the time that Docker made it can tell.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Volume {
    pub name: String,
    pub created_at: String,
    /// The label that it had, and must still have, and what that said.
    pub label: String,
    pub value: String,
    /// Written before Docker is asked to delete it: one that is gone was deleted then, also when the provisioner was
    /// killed right after.
    #[serde(with = "ms::maybe", skip_serializing_if = "Option::is_none", default)]
    pub deleting_since: Option<Time>,
}

/// It is of one container, and ends with it.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Adoption {
    pub handle: Handle,
    pub container: DockerId,
}

/// A create or a remove that ran lately, for `status`.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Recent {
    #[serde(flatten)]
    pub job: Job,
    runs: u32,
    #[serde(with = "ms")]
    first_seen: Time,
    #[serde(with = "ms::maybe")]
    pub ended_at: Option<Time>,
    ok: Option<bool>,
    pub code: Option<Code>,
}

/// A job that the hub accepted, until the hub knows its end.
#[derive(Serialize, Deserialize)]
pub(crate) struct Accepted {
    #[serde(flatten)]
    pub job: Job,
    #[serde(with = "ms")]
    since: Time,
    /// Without one it runs, or was cut off when the provisioner ended.
    outcome: Option<Outcome>,
    /// Written before a workspace is removed: after a kill it says what to look for.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub removing: Option<Removing>,
}

#[derive(Serialize, Deserialize)]
struct Outcome {
    #[serde(flatten)]
    end: End,
    /// When a start or a stop ended.
    #[serde(with = "ms::maybe", skip_serializing_if = "Option::is_none", default)]
    at: Option<Time>,
}

/// What a removal is about to take.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub(crate) struct Removing {
    #[serde(with = "ms")]
    pub at: Time,
    pub container: Option<Named>,
    pub network: Option<Named>,
}

impl Deletion {
    /// Of its volumes, for people.
    pub fn names(&self) -> String {
        self.volumes.iter().map(|volume| &*volume.name).collect::<Vec<_>>().join(", ")
    }
}

impl Removing {
    pub fn names(&self) -> Vec<String> {
        let container = self.container.iter().map(|Named { name, .. }| format!("container {name}"));
        container.chain(self.network.iter().map(|Named { name, .. }| format!("network {name}"))).collect()
    }
}

#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub(crate) struct Named {
    pub name: String,
    pub id: DockerId,
}

/// What a removal or a deletion took.
#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Taken {
    #[serde(with = "ms")]
    pub at: Time,
    pub kind: Took,
    pub handle: Handle,
    pub job: JobId,
    pub names: Vec<String>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Took {
    /// The container and the network.
    Removal,
    /// Volumes.
    Deletion,
}

/// About workspaces that sleep. What the limits count is kept for the hour that they look back.
#[derive(Default, Serialize, Deserialize)]
pub(crate) struct Sleep {
    /// Workspaces made by hand that may sleep.
    pub allowed: Vec<Handle>,
    pub forbidden: Vec<Handle>,
    stops: Vec<Stop>,
    places: Vec<Ran>,
    ran: Vec<Ran>,
    pub record: Vec<Slept>,
}

#[derive(Serialize, Deserialize)]
struct Stop {
    handle: Handle,
    #[serde(with = "ms")]
    at: Time,
}

/// A start or a stop that ran, for `status`.
#[derive(Serialize, Deserialize)]
pub(crate) struct Slept {
    #[serde(with = "ms")]
    pub at: Time,
    #[serde(rename = "type")]
    pub kind: Kind,
    pub handle: Handle,
    pub job: JobId,
    pub ok: bool,
    pub note: Option<Note>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(untagged)]
pub(crate) enum Note {
    Went(Went),
    Failed(Code),
}

/// How a start or a stop went that did not simply go well.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Went {
    /// There was nothing to do.
    Already,
    /// Its time to stop ran out, and Docker killed it.
    Unclean,
}

impl Default for State {
    fn default() -> Self {
        Self {
            version: VERSION,
            paused: false,
            window: vec![],
            held: vec![],
            deletions: vec![],
            adopted: vec![],
            released: vec![],
            recent: vec![],
            accepted: vec![],
            ran: vec![],
            taken: vec![],
            sleep: Sleep::default(),
        }
    }
}

// The file.
impl State {
    /// The state as it was written last; an empty one where there is none yet.
    pub fn read(folder: &Path) -> Result<Self> {
        let file = folder.join("state.json");
        let text = match std::fs::read_to_string(&file) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Self::default()),
            text => text.with_context(|| format!("{} cannot be read", file.display()))?,
        };
        Self::parse(&text).with_context(|| {
            format!("{} cannot be used (move it away to start with an empty state; pending deletions, adoptions and the day's counts are then forgotten)", file.display())
        })
    }

    fn parse(text: &str) -> Result<Self> {
        let value: Value = serde_json::from_str(text).context("it is not JSON")?;
        match value.get("version") {
            None => bail!("it names no version"),
            Some(version) if *version != VERSION => bail!("it is a state of version {version}, and this provisioner reads version {VERSION} alone"),
            // Read from the text once more, so that an error says where in the file it is.
            Some(_) => serde_json::from_str(text).context("it is not as this program writes it"),
        }
    }

    /// Writes it, whole or not at all, and only what still matters.
    pub fn write(&mut self, folder: &Path, now: Time) -> io::Result<()> {
        self.prune(now);
        let mut text = Vec::new();
        let mut json = serde_json::Serializer::with_formatter(&mut text, serde_json::ser::PrettyFormatter::with_indent(b" "));
        self.serialize(&mut json)?;
        text.push(b'\n');
        tilee_disk::replace_synced(&folder.join("state.json"), &text, 0o600)
    }

    fn prune(&mut self, now: Time) {
        self.window.retain(|counted| counted.at > now - DAY);
        let sleep = &mut self.sleep;
        sleep.stops.retain(|stop| stop.at > now - HOUR);
        sleep.places.retain(|place| place.at > now - HOUR);
        sleep.ran.retain(|ran| ran.at > now - HOUR);
        keep_last(&mut sleep.record, SLEEP_TOLD);
        keep_last(&mut self.recent, RECENT_KEPT);
        keep_last(&mut self.ran, RAN_KEPT);
        keep_last(&mut self.taken, TAKEN_KEPT);
    }
}

// What the limits count.
impl State {
    /// One that is more than a day ahead was counted while the machine's clock was wrong.
    fn in_window(&self, kind: Kind, now: Time) -> impl Iterator<Item = &Counted> {
        self.window.iter().filter(move |counted| counted.job.kind == kind && counted.at > now - DAY && counted.at <= now + DAY)
    }

    /// How many jobs of this kind count toward the day's limit.
    pub fn counted(&self, kind: Kind, now: Time) -> usize {
        self.in_window(kind, now).count()
    }

    /// How often this very job ran within the window.
    pub fn runs(&self, job: &Job, now: Time) -> u32 {
        self.in_window(job.kind, now).find(|counted| counted.job == *job).map_or(0, |counted| counted.runs)
    }

    /// Counts a create or a remove from this moment on, also one that counts already, so that no more of a kind than
    /// `limit` begin within any 24 hours. Without room it is not counted: then says when there is some, or never with a
    /// limit of 0. `None` as the limit is no limit.
    pub fn count(&mut self, job: &Job, limit: Option<usize>, now: Time) -> Result<(), Option<Time>> {
        if let Some(counted) = self.window.iter_mut().find(|counted| counted.job == *job && counted.at > now - DAY) {
            counted.at = now;
            return Ok(());
        }
        if let Some(limit) = limit {
            let mut times: Vec<Time> = self.in_window(job.kind, now).map(|counted| counted.at).collect();
            if times.len() >= limit {
                times.sort_unstable();
                // Once that one is a day old, fewer than the limit are left.
                return Err((limit > 0).then(|| times[times.len() - limit] + DAY));
            }
        }
        self.window.push(Counted { job: job.clone(), at: now, runs: 0 });
        Ok(())
    }

    /// Takes back the count of a job that does not come to run.
    pub(crate) fn uncount(&mut self, job: &Job) {
        self.window.retain(|counted| counted.job != *job || counted.runs > 0);
    }

    /// Counts a place for a start or a stop, or says why it gets none.
    pub(crate) fn count_place(&mut self, job: &Job, now: Time) -> Result<(), String> {
        let lately = || self.sleep.places.iter().filter(|place| place.at > now - HOUR);
        let same = lately().filter(|place| (place.job.kind, &place.job.handle) == (job.kind, &job.handle)).count();
        if same >= PLACES_PER_HOUR {
            return Err(format!("Refused: {same} {} jobs of this workspace in the last hour already.", job.kind));
        }
        let all = lately().count();
        if all >= PLACES_PER_HOUR_IN_ALL {
            return Err(format!("Refused: {all} start and stop jobs in the last hour already."));
        }
        self.sleep.places.push(Ran { job: job.clone(), at: now });
        Ok(())
    }

    /// How often a workspace was stopped in the last hour.
    pub fn stops(&self, handle: &Handle, now: Time) -> usize {
        self.sleep.stops.iter().filter(|stop| stop.handle == *handle && stop.at > now - HOUR).count()
    }

    pub(crate) fn count_stop(&mut self, handle: &Handle, now: Time) {
        self.sleep.stops.push(Stop { handle: handle.clone(), at: now });
    }
}

// The jobs that ran.
impl State {
    /// The job that had this one's id and was another one.
    pub(crate) fn other_of_id(&self, job: &Job, now: Time) -> Option<&Job> {
        let slept = self.sleep.ran.iter().filter(|ran| ran.at > now - HOUR);
        let ran = self.ran.iter().chain(slept).map(|ran| &ran.job);
        let known = ran.chain(self.window.iter().map(|counted| &counted.job)).chain(self.accepted.iter().map(|accepted| &accepted.job));
        known.into_iter().find(|known| known.id == job.id && *known != job)
    }

    /// Whether a create or a remove of this id has ever run.
    pub fn ran(&self, job: &JobId) -> bool {
        self.ran.iter().any(|ran| ran.job.id == *job)
    }

    /// Whether a start or a stop has run within the hour, or its end is not told yet.
    pub(crate) fn slept_already(&self, job: &Job, now: Time) -> bool {
        self.sleep.ran.iter().any(|ran| ran.job.id == job.id && ran.at > now - HOUR) || self.accepted.iter().any(|accepted| accepted.job.id == job.id)
    }

    pub fn accept(&mut self, job: &Job, now: Time) {
        self.accepted.retain(|accepted| accepted.job.id != job.id);
        self.accepted.push(Accepted { job: job.clone(), since: now, outcome: None, removing: None });
    }

    /// That a job runs now; how often it did with this time.
    pub fn begins(&mut self, job: &Job, now: Time) -> u32 {
        let ran = if job.kind.is_sleep() { &mut self.sleep.ran } else { &mut self.ran };
        if !ran.iter().any(|ran| ran.job.id == job.id) {
            ran.push(Ran { job: job.clone(), at: now });
        }
        if job.kind.is_sleep() {
            return 1;
        }
        match self.recent.iter_mut().find(|recent| recent.job.id == job.id) {
            Some(recent) => (recent.runs, recent.ended_at) = (recent.runs + 1, None),
            None => self.recent.push(Recent { job: job.clone(), runs: 1, first_seen: now, ended_at: None, ok: None, code: None }),
        }
        let counted = self.window.iter_mut().find(|counted| counted.job == *job);
        counted.map_or(1, |counted| {
            counted.runs += 1;
            counted.runs
        })
    }

    /// The end of a job, which is kept with one that the hub accepted until the hub knows it.
    pub fn ends(&mut self, job: &Job, end: &End, now: Time) {
        if let Some(recent) = self.recent.iter_mut().find(|recent| recent.job.id == job.id) {
            (recent.ended_at, recent.ok, recent.code) = (Some(now), Some(end.ok), end.code);
        }
        if let Some(accepted) = self.accepted.iter_mut().find(|accepted| accepted.job.id == job.id) {
            accepted.outcome = Some(Outcome { end: end.clone(), at: job.kind.is_sleep().then_some(now) });
            accepted.removing = None;
        }
    }

    /// The hub knows this end, and nothing more is told of the job. Of which kind it was, if its end was still to be told.
    pub(crate) fn end_is_known(&mut self, job: &JobId, end: &End) -> Option<Kind> {
        let at = self.accepted.iter().position(|accepted| accepted.job.id == *job && accepted.end() == Some(end))?;
        Some(self.accepted.remove(at).job.kind)
    }

    /// The ends of starts and stops that the hub has not taken within an hour. They are told no more: what runs, it hears
    /// with the inventory.
    pub(crate) fn give_up_ends(&mut self, now: Time) -> Vec<Job> {
        let is_over = |accepted: &mut Accepted| accepted.outcome.as_ref().and_then(|outcome| outcome.at).is_some_and(|at| at <= now - HOUR);
        self.accepted.extract_if(.., is_over).map(|accepted| accepted.job).collect()
    }

    pub fn accepted(&mut self, job: &JobId) -> Option<&mut Accepted> {
        self.accepted.iter_mut().find(|accepted| accepted.job.id == *job)
    }
}

// What is said of workspaces.
impl State {
    pub(crate) fn adopted(&self, handle: &Handle) -> Option<&DockerId> {
        self.adopted.iter().find(|adoption| adoption.handle == *handle).map(|adoption| &adoption.container)
    }

    /// Whether the workspace is this provisioner's, when something of it has the label that this machine puts there.
    pub fn manages(&self, handle: &Handle, made_here: bool) -> bool {
        made_here && !self.released.contains(handle)
    }

    /// Whether this provisioner stops and starts the workspace. Adopting one is about its removal and says nothing of it.
    pub fn may_sleep(&self, handle: &Handle, made_here: bool) -> bool {
        !self.sleep.forbidden.contains(handle) && (self.manages(handle, made_here) || self.sleep.allowed.contains(handle))
    }

    pub fn deletion(&self, handle: &Handle) -> Option<&Deletion> {
        self.deletions.iter().find(|deletion| deletion.handle == *handle)
    }

    /// This deletion, if nobody has taken it back.
    pub(crate) fn same_deletion(&mut self, deletion: &Deletion) -> Option<&mut Deletion> {
        self.deletions.iter_mut().find(|listed| (&listed.handle, &listed.job) == (&deletion.handle, &deletion.job))
    }

    /// Marks a volume as being deleted, or takes the mark back. False when its deletion was taken back.
    pub fn mark(&mut self, deletion: &Deletion, volume: &Volume, since: Option<Time>) -> bool {
        let listed = self.same_deletion(deletion).and_then(|deletion| deletion.volumes.iter_mut().find(|listed| listed.name == volume.name));
        listed.map(|volume| volume.deleting_since = since).is_some()
    }

    /// Nothing more is to be done with a volume. `deleted`: when it was, if it was this deletion that took it.
    pub(crate) fn is_done_with(&mut self, deletion: &Deletion, volume: &Volume, deleted: Option<Time>) {
        if let Some(at) = deleted
            && !self.deleted_by(&deletion.job).contains(&volume.name)
        {
            self.took(Took::Deletion, &deletion.handle, &deletion.job, vec![volume.name.clone()], at);
        }
        if let Some(listed) = self.same_deletion(deletion) {
            listed.volumes.retain(|listed| listed.name != volume.name);
        }
        self.deletions.retain(|deletion| !deletion.volumes.is_empty());
    }

    /// The volumes that were deleted after this job had removed their workspace.
    pub(crate) fn deleted_by(&self, job: &JobId) -> Vec<String> {
        self.taken.iter().filter(|taken| taken.kind == Took::Deletion && taken.job == *job).flat_map(|taken| taken.names.clone()).collect()
    }

    /// That something of a workspace was taken away. The volumes that one job's deletion takes are one entry.
    pub fn took(&mut self, kind: Took, handle: &Handle, job: &JobId, names: Vec<String>, at: Time) {
        match self.taken.last_mut() {
            Some(last) if kind == Took::Deletion && last.kind == kind && last.job == *job => {
                last.names.extend(names);
                last.at = at;
            }
            _ => self.taken.push(Taken { at, kind, handle: handle.clone(), job: job.clone(), names }),
        }
    }
}

impl Accepted {
    pub fn end(&self) -> Option<&End> {
        self.outcome.as_ref().map(|outcome| &outcome.end)
    }
}

/// A moment as a number, in this file alone.
mod ms {
    use serde::{Deserialize, Deserializer, Serialize, Serializer};
    use tilee_clock::Time;

    pub fn serialize<S: Serializer>(at: &Time, serializer: S) -> Result<S::Ok, S::Error> {
        at.0.serialize(serializer)
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Time, D::Error> {
        i64::deserialize(deserializer).map(Time)
    }

    pub mod maybe {
        use super::{Deserialize, Deserializer, Serialize, Serializer, Time};

        pub fn serialize<S: Serializer>(at: &Option<Time>, serializer: S) -> Result<S::Ok, S::Error> {
            at.map(|at| at.0).serialize(serializer)
        }

        pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<Time>, D::Error> {
            Ok(Option::deserialize(deserializer)?.map(Time))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job(number: usize, kind: Kind, handle: &str) -> Job {
        Job { id: format!("pj_{number:022}").as_str().try_into().unwrap(), kind, handle: handle.try_into().unwrap() }
    }

    fn at(hours: i64) -> Time {
        "2026-12-20T08:00:00.123Z".parse::<Time>().unwrap() + HOUR * u32::try_from(hours).unwrap()
    }

    #[test]
    fn a_file_of_the_provisioner_before_this_one_is_read_and_written_as_it_was() {
        // Written by that of version 0.5, with everything that it could have in it.
        let before = include_str!("state/version-5.json");
        let folder = tempfile::tempdir().unwrap();
        State::parse(before).unwrap().write(folder.path(), at(0)).unwrap();
        assert_eq!(std::fs::read_to_string(folder.path().join("state.json")).unwrap(), before);
        assert!(State::read(folder.path()).unwrap().paused);
    }

    #[test]
    fn what_is_not_there_yet_is_empty_and_what_is_not_a_state_stops_the_start() {
        let folder = tempfile::tempdir().unwrap();
        State::read(folder.path()).unwrap().write(folder.path(), at(0)).unwrap();
        let file = folder.path().join("state.json");
        let empty = std::fs::read_to_string(&file).unwrap();

        let refused = |text: &str| {
            std::fs::write(&file, text).unwrap();
            format!("{:#}", State::read(folder.path()).err().expect(text))
        };
        let begins =
            format!("{} cannot be used (move it away to start with an empty state; pending deletions, adoptions and the day's counts are then forgotten): ", file.display());
        for (text, why) in [
            ("{", "it is not JSON"),
            ("[5]", "it names no version"),
            (r#"{"version":4}"#, "it is a state of version 4, and this provisioner reads version 5 alone"),
            (r#"{"version":5}"#, "it is not as this program writes it"),
        ] {
            assert!(refused(text).starts_with(&(begins.clone() + why)), "{text}");
        }
        for (list, entry) in
            [("adopted", r#""../x""#), ("adopted", r#"{"handle":"ann","container":"abc"}"#), ("held", r#"{"id":"x","type":"create","handle":"ann","since":1,"reason":"pause"}"#)]
        {
            let text = empty.replacen(&format!("\"{list}\": []"), &format!("\"{list}\": [{entry}]"), 1);
            assert!(refused(&text).contains("it is not as this program writes it"), "{text}");
        }
    }

    #[test]
    fn within_any_24_hours_no_more_are_counted_than_the_limit() {
        let mut state = State::default();
        let [ann, bob, cyd] = [(1, "ann"), (2, "bob"), (3, "cyd")].map(|(number, handle)| job(number, Kind::Remove, handle));
        assert_eq!(state.count(&ann, Some(0), at(0)), Err(None));
        assert_eq!(state.count(&ann, Some(2), at(0)), Ok(()));
        assert_eq!(state.count(&bob, Some(2), at(5)), Ok(()));
        // The other kind has a count of its own, and one that counts already does so from now on.
        assert_eq!(state.count(&job(4, Kind::Create, "dan"), Some(1), at(5)), Ok(()));
        assert_eq!(state.count(&ann, Some(2), at(6)), Ok(()));
        assert_eq!(state.count(&cyd, Some(2), at(7)), Err(Some(at(29))));
        assert_eq!(state.count(&cyd, Some(1), at(7)), Err(Some(at(30))));
        assert_eq!(state.count(&cyd, Some(2), at(28)), Err(Some(at(29))));
        assert_eq!(state.count(&cyd, Some(2), at(29)), Ok(()));
        // Without a limit, for one that the administrator released, it is counted all the same.
        assert_eq!((state.count(&bob, None, at(29)), state.counted(Kind::Remove, at(29))), (Ok(()), 3));

        // One that did not run counts no more, and neither does one that was counted by a clock far ahead.
        state.begins(&ann, at(29));
        [&ann, &bob].iter().for_each(|job| state.uncount(job));
        assert_eq!(state.counted(Kind::Remove, at(29)), 2);
        assert_eq!(state.counted(Kind::Remove, at(1)), 1);
    }

    #[test]
    fn what_no_longer_matters_goes_with_time_and_nothing_else_pushes_it_out() {
        let folder = tempfile::tempdir().unwrap();
        let mut state = State::default();
        // Four days with a stop or a start every three minutes, and a removal every hour.
        for number in 0..2000 {
            let (kind, now) = (if number % 2 == 0 { Kind::Stop } else { Kind::Start }, at(0) + Duration::from_secs(number as u64 * 180));
            let slept = job(number, kind, &format!("w{}", number % 40));
            state.count_place(&slept, now).unwrap();
            state.begins(&slept, now);
            state.count_stop(&slept.handle, now);
            state.sleep.record.push(Slept { at: now, kind, handle: slept.handle, job: slept.id, ok: true, note: None });
            if number % 5 == 0 {
                let removal = job(10_000 + number, Kind::Remove, "ann");
                state.begins(&removal, now);
                state.took(Took::Removal, &removal.handle, &removal.id, vec!["container board-ws-ann".into()], now);
            }
            if number % 100 == 99 {
                state.write(folder.path(), now).unwrap();
            }
        }
        let sleep = &state.sleep;
        assert_eq!([sleep.stops.len(), sleep.places.len(), sleep.ran.len(), sleep.record.len()], [20, 20, 20, 200]);
        assert_eq!([state.taken.len(), state.recent.len(), state.ran.len()], [200, 300, 400]);
        assert!(state.ran(&job(10_000, Kind::Remove, "ann").id));
    }
}
