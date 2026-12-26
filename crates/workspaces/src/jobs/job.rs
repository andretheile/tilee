//! A job as it is kept, in the table `workspace_jobs`.

use rusqlite::{Params, Row, params};
use tilee_kit::{Answer, Everyone, Time, secrets};
use tilee_storage::{Profile, Text, WorkspaceMode};

use crate::machines::Placed;
use crate::words::words;

/// How much of a job's token the one who accepts it names: so many hexadecimal characters of its hash.
const TOKEN_NAMED: usize = 16;

words! {
    /// What is to be done with a workspace.
    pub(crate) enum Kind { Create = "create", Remove = "remove", Start = "start", Stop = "stop" }

    pub(crate) enum State { Queued = "queued", Sent = "sent", Held = "held", Accepted = "accepted", Done = "done", Failed = "failed" }

    /// How far a provisioner is with a job.
    pub(crate) enum Step { Accepted = "accepted", Network = "network", Volumes = "volumes", Prepare = "prepare", Start = "start" }
}

/// What a provisioner says when one more workspace that is awake does not fit into its machine's memory.
pub(super) const NO_MEMORY: &str = "memory_budget";

#[derive(Clone, Debug)]
pub(crate) struct Job {
    pub id: String,
    /// Whose workspace: the machines know it by this name.
    pub handle: String,
    pub kind: Kind,
    pub state: State,
    /// When it became what it is.
    pub since: Time,
    pub step: Option<Step>,
    /// Why it failed, the last time.
    pub code: Option<String>,
    /// What the provisioner said, which is only for those who run the server.
    pub message: Option<String>,
    pub image: Option<String>,
    /// The machine that it was sent to last.
    pub machine: Option<String>,
    /// How many times it failed.
    pub attempts: i64,
    /// It waits until then.
    pub until: Option<Time>,
    pub created_at: Time,
    /// The hash of the token that it brings.
    pub token: Option<String>,
    /// When the runner of the workspace that it made connected.
    pub ready_at: Option<Time>,
}

const COLUMNS: &str = "id, handle, type, state, updated_at, step, code, message, image, machine, attempts, held_until, created_at, token_hash, ready_at";

/// Those that go on, and new workspaces whose runner has not come yet. The index `workspace_jobs_live` has these.
const LIVE: &str = "state NOT IN ('done', 'failed') OR (state = 'done' AND type = 'create' AND ready_at IS NULL)";

/// Those that made a workspace, and those that failed when some of it may have been there.
pub(crate) const LEFT_SOMETHING: &str = "state = 'done' OR code IN ('docker_error', 'prepare_failed', 'start_failed', 'no_connect', 'timeout')";

impl Job {
    fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        let time = |at: usize| row.get::<_, Option<Text>>(at).map(|text| text.map(|Text(time)| time));
        Ok(Self {
            id: row.get(0)?,
            handle: row.get(1)?,
            kind: row.get(2)?,
            state: row.get(3)?,
            since: row.get::<_, Text>(4)?.0,
            step: row.get(5)?,
            code: row.get(6)?,
            message: row.get(7)?,
            image: row.get(8)?,
            machine: row.get(9)?,
            attempts: row.get(10)?,
            until: time(11)?,
            created_at: row.get::<_, Text>(12)?.0,
            token: row.get(13)?,
            ready_at: time(14)?,
        })
    }

    fn found(everyone: &Everyone<'_>, which: &str, with: impl Params) -> Answer<Vec<Self>> {
        let mut jobs = everyone.db().prepare_cached(&format!("SELECT {COLUMNS} FROM workspace_jobs WHERE {which}"))?;
        Ok(jobs.query_map(with, Self::read)?.collect::<Result<_, _>>()?)
    }

    pub fn live(everyone: &Everyone<'_>) -> Answer<Vec<Self>> {
        Self::found(everyone, &format!("{LIVE} ORDER BY created_at, rowid"), [])
    }

    /// The jobs that made a workspace for the account, or were to, the oldest first; not those from before there was the
    /// account, as somebody else may have had its handle.
    pub(crate) fn that_made(everyone: &Everyone<'_>, account: &Profile) -> Answer<Vec<Self>> {
        Self::found(everyone, "handle = ? AND type = 'create' AND created_at >= ? ORDER BY created_at, rowid", [&account.handle, &account.created_at])
    }

    /// The last tries to make the workspaces of accounts that wait for them, where that failed; the `most` that did so last.
    pub(crate) fn that_failed(everyone: &Everyone<'_>, most: usize) -> Answer<Vec<Self>> {
        let which = "type = 'create' AND state = 'failed' AND ready_at IS NULL
             AND EXISTS (SELECT 1 FROM users u WHERE u.handle = workspace_jobs.handle AND u.workspace_mode = 'provisioned' AND u.created_at <= workspace_jobs.created_at)
             AND NOT EXISTS (SELECT 1 FROM workspace_jobs k WHERE k.handle = workspace_jobs.handle AND k.type = 'create'
               AND (k.created_at, k.rowid) > (workspace_jobs.created_at, workspace_jobs.rowid))
           ORDER BY updated_at DESC LIMIT ?";
        Self::found(everyone, which, [most as i64])
    }

    /// The one that goes on about the workspace of `handle`, of which there is one at a time.
    pub fn open(everyone: &Everyone<'_>, handle: &str) -> Answer<Option<Self>> {
        Ok(Self::found(everyone, "handle = ? AND state NOT IN ('done', 'failed')", [handle])?.pop())
    }

    /// Those that go on, the oldest first.
    pub fn open_ones(everyone: &Everyone<'_>) -> Answer<Vec<Self>> {
        Self::found(everyone, "state NOT IN ('done', 'failed') ORDER BY created_at, rowid", [])
    }

    /// Whether another one than `than` goes on about it.
    pub fn is_other(everyone: &Everyone<'_>, handle: &str, than: &str) -> Answer<bool> {
        Ok(Self::open(everyone, handle)?.is_some_and(|job| job.id != than))
    }

    /// How often the workspace of `handle` was stopped since then.
    pub fn stops(everyone: &Everyone<'_>, handle: &str, since: Time) -> Answer<u32> {
        let mut stops = everyone.db().prepare_cached("SELECT COUNT(*) FROM workspace_jobs WHERE handle = ? AND type = 'stop' AND state = 'done' AND updated_at > ?")?;
        Ok(stops.query_one((handle, Text(since)), |row| row.get(0))?)
    }

    /// The one with this id.
    pub(crate) fn with_id(everyone: &Everyone<'_>, id: &str) -> Answer<Option<Self>> {
        Ok(Self::found(everyone, "id = ?", [id])?.pop())
    }

    /// Those that go on, the oldest first, and the `most` that ended last.
    pub fn all(everyone: &Everyone<'_>, most: u32) -> Answer<[Vec<Self>; 2]> {
        Ok([Self::open_ones(everyone)?, Self::found(everyone, "state IN ('done', 'failed') ORDER BY updated_at DESC, rowid DESC LIMIT ?", [most])?])
    }

    pub fn new_id() -> String {
        format!("pj_{}", secrets::random::<16>())
    }

    /// Queues one that makes a workspace for the account; its id.
    pub fn queue(everyone: &Everyone<'_>, account: &Profile) -> Answer<String> {
        let id = Self::new_id();
        everyone.queue_create(&account.handle, &id)?;
        Ok(id)
    }

    /// Queues one that starts, stops or removes the workspace of `handle`; its id. Nothing else may go on with it.
    /// `machine`: where it is, if no machine lists it.
    pub(crate) fn queue_other(everyone: &Everyone<'_>, handle: &str, kind: Kind, machine: Option<&str>) -> Answer<String> {
        let (id, now) = (Self::new_id(), Text(everyone.now()));
        let queue = "INSERT INTO workspace_jobs (id, handle, type, state, machine, created_at, updated_at) VALUES (?1, ?2, ?3, 'queued', ?4, ?5, ?5)";
        everyone.db().prepare_cached(queue)?.execute(params![id, handle, kind, machine, now])?;
        Ok(id)
    }

    /// Queues one that tries again to make the workspace of an account, if the last try failed and nothing goes on; its id.
    pub(crate) fn queue_again(everyone: &Everyone<'_>, account: &Profile) -> Answer<Option<String>> {
        let last = Self::that_made(everyone, account)?.pop();
        // If its runner came after all, somebody made it by hand.
        let has_failed = last.is_some_and(|job| job.state == State::Failed && job.ready_at.is_none());
        let is_wanted = has_failed && account.workspace_mode == WorkspaceMode::Provisioned && !Self::is_other(everyone, &account.handle, "")?;
        is_wanted.then(|| Self::queue(everyone, account)).transpose()
    }

    /// The last one with which a provisioner began to make the workspace of `handle`.
    pub(crate) fn that_began(everyone: &Everyone<'_>, handle: &str) -> Answer<Option<Self>> {
        let which = format!("handle = ? AND type = 'create' AND (step IS NOT NULL OR ready_at IS NOT NULL OR {LEFT_SOMETHING}) ORDER BY created_at, rowid");
        Ok(Self::found(everyone, &which, [handle])?.pop())
    }

    /// Forgets all jobs of a workspace that is no concern of the hub's any more, or whose account goes. A provisioner that
    /// still says something of one hears that there is none, and forgets it as well.
    pub fn forget(everyone: &Everyone<'_>, handle: &str) -> Answer<()> {
        everyone.db().execute("DELETE FROM workspace_jobs WHERE handle = ?", [handle])?;
        Ok(())
    }

    pub fn becomes(&mut self, state: State, now: Time) {
        (self.state, self.since, self.until) = (state, now, None);
    }

    pub fn keep(&self, everyone: &Everyone<'_>) -> Answer<()> {
        let mut keep = everyone.db().prepare_cached(
            "UPDATE workspace_jobs SET state = ?, updated_at = ?, step = ?, code = ?, message = ?, image = ?, machine = ?, attempts = ?, held_until = ?,
               token_hash = ?, ready_at = ? WHERE id = ?",
        )?;
        let Self { id, state, since, step, code, message, image, machine, attempts, until, token, ready_at, .. } = self;
        keep.execute(params![state, Text(*since), step, code, message, image, machine, attempts, until.map(Text), token, ready_at.map(Text), id])?;
        Ok(())
    }

    pub fn placed(&self) -> Placed<'_> {
        Placed { handle: &self.handle, machine: self.machine.as_deref(), is_new: self.kind == Kind::Create }
    }

    /// Whether it makes a workspace that no machine had memory for.
    pub fn waits_for_room(&self) -> bool {
        self.kind == Kind::Create && self.state == State::Queued && self.code.as_deref() == Some(NO_MEMORY)
    }

    pub fn is_open(&self) -> bool {
        !matches!(self.state, State::Done | State::Failed)
    }

    /// Whether whoever accepts it has the token that it was sent with last, by the first characters of its hash. A job that
    /// brings none is accepted without.
    pub(crate) fn is_named_by(&self, token: Option<&str>) -> bool {
        match (self.kind, token) {
            (Kind::Create, Some(named)) => self.token.as_ref().is_some_and(|token| secrets::is_same(&named.to_ascii_lowercase(), &token[..TOKEN_NAMED])),
            (Kind::Create, None) => false,
            (_, token) => token.is_none(),
        }
    }
}
