use rusqlite::params;
use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::json::Json;
use crate::question::Account;

/// An agent session of an archive.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Kept {
    conversation: String,
    session: String,
    /// The next run starts it.
    fresh: bool,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Archive {
    messages: Vec<Json>,
    sessions: Vec<Kept>,
}

impl Account<'_> {
    pub(super) fn sessions(&self) -> Result<Vec<Kept>> {
        let mut rows = self.db().prepare_cached("SELECT conversation, session, fresh FROM sessions ORDER BY conversation")?;
        Ok(rows.query_map([], |row| Ok(Kept { conversation: row.get(0)?, session: row.get(1)?, fresh: row.get(2)? }))?.collect::<rusqlite::Result<_>>()?)
    }

    /// Replaces the chat. The runs that wait or go stay, as the hub has them.
    pub(super) fn import_chat(&self, Archive { messages, sessions }: &Archive) -> Result<()> {
        self.file.change(|| {
            self.db().execute_batch("DELETE FROM messages; DELETE FROM sessions; DELETE FROM runs WHERE ended_at IS NOT NULL;")?;
            for message in messages {
                self.say(message, None)?;
            }
            for Kept { conversation, session, fresh } in sessions {
                self.db().execute("INSERT INTO sessions (conversation, session, fresh) VALUES (?, ?, ?)", params![conversation, session, fresh])?;
            }
            Ok(())
        })
    }

    /// The runs whose message a person sent for this account no longer name them. Answers how many there are.
    pub fn forget_sender(&self, person: &str) -> Result<usize> {
        Ok(self.db().prepare_cached("UPDATE runs SET run = json_remove(run, '$.sentBy') WHERE run ->> '$.sentBy' = ?")?.execute([person])?)
    }
}
