//! What is kept of playbooks: those that their person switched off, and which came with an idea of the gallery.

use std::collections::BTreeMap;

use rusqlite::{OptionalExtension as _, Row, params};
use schemars::JsonSchema;
use serde::Serialize;
use tilee_kit::{Answer, Everyone, Time};
use tilee_storage::Text;

/// A playbook that its person switched off. One that is on is only in the workspace.
pub(super) struct Off {
    /// What they read, and may switch on again.
    pub text: String,
    pub sha256: String,
    pub since: Time,
    /// The workspace still has it, so the assistant would follow it.
    pub is_there: bool,
    /// The builder wrote it again after it was switched off.
    pub is_rewritten: bool,
}

/// Where a playbook is from that came with an idea of the gallery.
pub(super) struct Taken {
    pub idea: String,
    pub version: i64,
    /// What its person was shown.
    pub text: String,
    pub sha256: String,
    /// When they said yes to that; nothing after a no.
    pub agreed_at: Option<Time>,
    /// The hub switched it off by itself, and when.
    pub stopped: Option<(Stopped, Time)>,
}

/// Why the hub switched one off by itself.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "PlaybookStopped")]
pub(crate) enum Stopped {
    /// The gallery lists its idea no more.
    Dropped,
    /// An administrator hid it.
    Hidden,
}

impl Off {
    const ALL: &str = "SELECT widget, text, sha256, decided_at, pending, rewritten FROM playbook_consents WHERE user_id = ?";

    /// All of an account, by their tiles.
    pub fn all(everyone: &Everyone<'_>, account: &str) -> Answer<BTreeMap<String, Self>> {
        Ok(everyone.db().prepare_cached(Self::ALL)?.query_map([account], Self::read)?.collect::<Result<_, _>>()?)
    }

    pub fn of(everyone: &Everyone<'_>, account: &str, tile: &str) -> Answer<Option<Self>> {
        let mut one = everyone.db().prepare_cached(&format!("{} AND widget = ?", Self::ALL))?;
        Ok(one.query_row([account, tile], Self::read).optional()?.map(|(_, off)| off))
    }

    fn read(row: &Row<'_>) -> rusqlite::Result<(String, Self)> {
        let since: Text = row.get(3)?;
        Ok((row.get(0)?, Self { text: row.get(1)?, sha256: row.get(2)?, since: since.0, is_there: row.get(4)?, is_rewritten: row.get(5)? }))
    }

    /// Whether the workspace of an account still has one that is switched off.
    pub(crate) fn is_any_there(everyone: &Everyone<'_>, account: &str) -> Answer<bool> {
        Ok(everyone.db().prepare_cached("SELECT 1 FROM playbook_consents WHERE user_id = ? AND pending = 1")?.exists([account])?)
    }

    pub fn keep(&self, everyone: &Everyone<'_>, account: &str, tile: &str) -> Answer<()> {
        let mut keep = everyone.db().prepare_cached(
            "INSERT INTO playbook_consents (user_id, widget, text, sha256, decided_at, pending, rewritten) VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (user_id, widget) DO UPDATE SET text = excluded.text, sha256 = excluded.sha256, decided_at = excluded.decided_at,
               pending = excluded.pending, rewritten = excluded.rewritten",
        )?;
        keep.execute(params![account, tile, self.text, self.sha256, Text(self.since), self.is_there, self.is_rewritten])?;
        Ok(())
    }

    pub fn forget(everyone: &Everyone<'_>, account: &str, tile: &str) -> Answer<()> {
        everyone.db().prepare_cached("DELETE FROM playbook_consents WHERE user_id = ? AND widget = ?")?.execute([account, tile])?;
        Ok(())
    }
}

impl Taken {
    const ALL: &str = "SELECT widget, entry, version, text, sha256, agreed_at, stopped, stopped_at FROM taken_playbooks WHERE user_id = ?";

    pub fn all(everyone: &Everyone<'_>, account: &str) -> Answer<BTreeMap<String, Self>> {
        Ok(everyone.db().prepare_cached(Self::ALL)?.query_map([account], Self::read)?.collect::<Result<_, _>>()?)
    }

    pub fn of(everyone: &Everyone<'_>, account: &str, tile: &str) -> Answer<Option<Self>> {
        let mut one = everyone.db().prepare_cached(&format!("{} AND widget = ?", Self::ALL))?;
        Ok(one.query_row([account, tile], Self::read).optional()?.map(|(_, taken)| taken))
    }

    fn read(row: &Row<'_>) -> rusqlite::Result<(String, Self)> {
        let (agreed_at, why, stopped_at): (Option<Text>, Option<String>, Option<Text>) = (row.get(5)?, row.get(6)?, row.get(7)?);
        let stopped = why.zip(stopped_at).map(|(why, at)| (if why == "hidden" { Stopped::Hidden } else { Stopped::Dropped }, at.0));
        Ok((row.get(0)?, Self { idea: row.get(1)?, version: row.get(2)?, text: row.get(3)?, sha256: row.get(4)?, agreed_at: agreed_at.map(|at| at.0), stopped }))
    }

    /// The ideas that any came with.
    pub fn ideas(everyone: &Everyone<'_>) -> Answer<Vec<String>> {
        let mut ideas = everyone.db().prepare_cached("SELECT DISTINCT entry FROM taken_playbooks")?;
        Ok(ideas.query_map([], |row| row.get(0))?.collect::<Result<_, _>>()?)
    }

    /// The accounts and tiles whose playbook came with an idea and is on, as far as anything here says.
    pub fn on(everyone: &Everyone<'_>, idea: &str) -> Answer<Vec<(String, String)>> {
        let mut on = everyone.db().prepare_cached(
            "SELECT user_id, widget FROM taken_playbooks t WHERE entry = ?
               AND NOT EXISTS (SELECT 1 FROM playbook_consents c WHERE c.user_id = t.user_id AND c.widget = t.widget)",
        )?;
        Ok(on.query_map([idea], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<Result<_, _>>()?)
    }

    pub fn keep(&self, everyone: &Everyone<'_>, account: &str, tile: &str) -> Answer<()> {
        let (why, stopped_at) = self.stopped.map(|(why, at)| (if why == Stopped::Hidden { "hidden" } else { "dropped" }, Text(at))).unzip();
        let mut keep = everyone.db().prepare_cached(
            "INSERT INTO taken_playbooks (user_id, widget, entry, version, text, sha256, agreed_at, stopped, stopped_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (user_id, widget) DO UPDATE SET entry = excluded.entry, version = excluded.version, text = excluded.text, sha256 = excluded.sha256,
               agreed_at = excluded.agreed_at, stopped = excluded.stopped, stopped_at = excluded.stopped_at",
        )?;
        keep.execute(params![account, tile, self.idea, self.version, self.text, self.sha256, self.agreed_at.map(Text), why, stopped_at])?;
        Ok(())
    }

    pub fn forget(everyone: &Everyone<'_>, account: &str, tile: &str) -> Answer<()> {
        everyone.db().prepare_cached("DELETE FROM taken_playbooks WHERE user_id = ? AND widget = ?")?.execute([account, tile])?;
        Ok(())
    }
}
