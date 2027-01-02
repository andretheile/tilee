//! What is kept of how a workspace sleeps, in the table `workspace_sleep`.

use std::sync::Arc;

use rusqlite::{OptionalExtension as _, Params, Row, params};
use schemars::JsonSchema;
use serde::Serialize;
use tilee_kit::{Answer, Everyone, Time};
use tilee_storage::Text;

use crate::words::words;

words! {
    /// What a workspace is woken for. It is kept with it, and an operator reads it.
    pub enum Why {
        /// Its person opened Tilee.
        Page = "page",
        Chat = "chat",
        Job = "job",
        Upload = "upload",
        SignIn = "sign-in",
        SignOut = "sign-out",
        Connect = "connect",
        Check = "check",
        /// Something from a gallery is put on the board.
        Take = "take",
        /// Something that a program published for the account waits for it.
        Publish = "publish",
        Restore = "restore",
        Edit = "edit",
        Refresh = "refresh",
        Secret = "secret",
        Database = "database",
        Notes = "notes",
        /// Its person looks at what a tile finds out.
        Query = "query",
        /// Somebody else does.
        Viewer = "viewer",
        Routine = "routine",
        /// A tile is refreshed at its time.
        ScheduledRefresh = "scheduled-refresh",
        /// Another program sent a tile something that its script takes.
        Push = "push",
        Retry = "retry",
        Setting = "setting",
        /// Whoever runs the server wants it.
        Admin = "admin",
        Project = "project",
    }

    #[derive(Serialize, JsonSchema)]
    #[serde(rename_all = "snake_case")]
    pub enum SleepState { Awake = "awake", FallingAsleep = "falling_asleep", Asleep = "asleep", Waking = "waking" }

    /// Why it did not wake, as far as its person is told.
    #[derive(Serialize, JsonSchema)]
    #[serde(rename_all = "snake_case")]
    #[schemars(rename = "WakeTrouble")]
    pub enum Trouble {
        /// Its machine could not start it, or its runner did not come.
        Start = "start",
        /// The server has no room for one more that is awake.
        Full = "full",
    }
}

impl Why {
    /// Whether it is woken only for a moment, for others or for what comes by itself. It then sleeps again as soon as that
    /// is done, nobody else is put to sleep to make room for it, and it is no trouble of its person's when it fails.
    pub(super) const fn is_quiet(self) -> bool {
        matches!(self, Self::Viewer | Self::Publish | Self::ScheduledRefresh | Self::Push)
    }
}

#[derive(Clone, Debug)]
pub(super) struct Kept {
    pub account: Arc<str>,
    /// The name by which its machine knows it.
    pub handle: String,
    pub state: SleepState,
    /// Since when it is what it is.
    pub since: Time,
    pub woke_for: Option<Why>,
    pub woke_at: Option<Time>,
    /// Why its person was last told that it did not wake, until it is tried again.
    pub failed: Option<Trouble>,
    /// The job that starts or stops it now.
    pub job: Option<String>,
    /// When the last page of its account closed.
    pub page_closed_at: Option<Time>,
    /// When it was last woken for somebody else, and for what programs publish.
    pub viewer_wake_at: Option<Time>,
    pub publish_wake_at: Option<Time>,
    /// Its account lets it sleep.
    pub may_sleep: bool,
    /// When those who run the server were told that it does not wake.
    pub mailed_at: Option<Time>,
}

/// None of an account that is being deleted, whose workspace is removed.
const FROM: &str = "SELECT u.id, u.handle, s.state, s.since, s.woke_for, s.woke_at, s.failed, s.job, s.page_closed_at, s.viewer_wake_at, s.publish_wake_at, s.allowed,
    s.mailed_at FROM (SELECT id, handle FROM users WHERE id NOT IN (SELECT user_id FROM account_deletions)) u";

impl Kept {
    fn found(everyone: &Everyone<'_>, which: &str, with: impl Params) -> Answer<Vec<Self>> {
        let now = everyone.now();
        let read = |row: &Row<'_>| {
            let time = |at: usize| row.get::<_, Option<Text>>(at).map(|text| text.map(|Text(time)| time));
            Ok(Self {
                account: row.get::<_, String>(0)?.into(),
                handle: row.get(1)?,
                state: row.get::<_, Option<_>>(2)?.unwrap_or(SleepState::Awake),
                since: time(3)?.unwrap_or(now),
                woke_for: row.get(4)?,
                woke_at: time(5)?,
                failed: row.get(6)?,
                job: row.get(7)?,
                page_closed_at: time(8)?,
                viewer_wake_at: time(9)?,
                publish_wake_at: time(10)?,
                may_sleep: row.get::<_, Option<_>>(11)?.unwrap_or(true),
                mailed_at: time(12)?,
            })
        };
        let mut kept = everyone.db().prepare_cached(&format!("{FROM} {which}"))?;
        Ok(kept.query_map(with, read)?.collect::<Result<_, _>>()?)
    }

    /// Of an account, also when nothing is kept of it yet; `None` when there is no such account any more.
    pub fn of(everyone: &Everyone<'_>, account: &str) -> Answer<Option<Self>> {
        Ok(Self::found(everyone, "LEFT JOIN workspace_sleep s ON s.user_id = u.id WHERE u.id = ?", [account])?.pop())
    }

    /// Of the account that has this handle.
    pub fn called(everyone: &Everyone<'_>, handle: &str) -> Answer<Option<Self>> {
        Ok(Self::found(everyone, "LEFT JOIN workspace_sleep s ON s.user_id = u.id WHERE u.handle = ?", [handle])?.pop())
    }

    /// All of which something is kept: every workspace that ever was connected while the server had machines.
    pub fn all(everyone: &Everyone<'_>) -> Answer<Vec<Self>> {
        Self::found(everyone, "JOIN workspace_sleep s ON s.user_id = u.id ORDER BY u.id", [])
    }

    /// When it was woken last for others than its account, for this; `None` for what its account wants itself.
    pub(crate) fn disturbed_at(&mut self, why: Why) -> Option<&mut Option<Time>> {
        match why {
            Why::Viewer => Some(&mut self.viewer_wake_at),
            Why::Publish => Some(&mut self.publish_wake_at),
            _ => None,
        }
    }

    pub fn becomes(&mut self, state: SleepState, now: Time) {
        if self.state != state {
            (self.state, self.since) = (state, now);
        }
    }

    pub fn keep(&self, everyone: &Everyone<'_>) -> Answer<()> {
        let mut keep = everyone.db().prepare_cached(
            "INSERT INTO workspace_sleep (user_id, state, since, woke_for, woke_at, failed, job, page_closed_at, viewer_wake_at, publish_wake_at, allowed, mailed_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (user_id) DO UPDATE SET state = excluded.state, since = excluded.since, woke_for = excluded.woke_for, woke_at = excluded.woke_at,
               failed = excluded.failed, job = excluded.job, page_closed_at = excluded.page_closed_at, viewer_wake_at = excluded.viewer_wake_at,
               publish_wake_at = excluded.publish_wake_at, allowed = excluded.allowed, mailed_at = excluded.mailed_at",
        )?;
        let Self { account, state, since, woke_for, woke_at, failed, job, page_closed_at, viewer_wake_at, publish_wake_at, may_sleep, mailed_at, .. } = self;
        let [woke_at, page_closed_at, viewer_wake_at, publish_wake_at, mailed_at] = [woke_at, page_closed_at, viewer_wake_at, publish_wake_at, mailed_at].map(|at| at.map(Text));
        keep.execute(params![&**account, state, Text(*since), woke_for, woke_at, failed, job, page_closed_at, viewer_wake_at, publish_wake_at, may_sleep, mailed_at])?;
        Ok(())
    }
}

/// Counts that a workspace is woken now. A day of these is kept, for an operator.
pub(super) fn count_wake(everyone: &Everyone<'_>, account: &str, why: Why) -> Answer<()> {
    let now = everyone.now();
    everyone.db().prepare_cached("DELETE FROM workspace_wakes WHERE at < ?")?.execute([Text(now - DAY)])?;
    everyone.db().prepare_cached("INSERT INTO workspace_wakes (user_id, at, reason) VALUES (?, ?, ?)")?.execute(params![account, Text(now), why])?;
    Ok(())
}

pub(super) fn wakes_today(everyone: &Everyone<'_>, account: &str) -> Answer<u32> {
    let mut wakes = everyone.db().prepare_cached("SELECT COUNT(*) FROM workspace_wakes WHERE user_id = ? AND at > ?")?;
    Ok(wakes.query_one((account, Text(everyone.now() - DAY)), |row| row.get(0)).optional()?.unwrap_or_default())
}

const DAY: std::time::Duration = std::time::Duration::from_secs(24 * 60 * 60);
