use rusqlite::params;
use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::json::Json;
use crate::question::{Account, Own};

/// The agent session of a conversation, as an archive has it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ArchivedSession {
    pub conversation: String,
    pub session: String,
    /// The next run starts it.
    pub fresh: bool,
}

/// What an archive has of a chat. A message of it has an id of its own already.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ArchivedChat {
    pub messages: Vec<Json>,
    pub sessions: Vec<ArchivedSession>,
}

impl Own<'_> {
    /// Replaces the chat. The runs that wait or go stay.
    pub fn import_chat(&self, chat: &ArchivedChat) -> Result<()> {
        Account::import_chat(self, chat)
    }
}

impl Account<'_> {
    /// The agent sessions of the conversations.
    pub fn sessions(&self) -> Result<Vec<ArchivedSession>> {
        let mut rows = self.db().prepare_cached("SELECT conversation, session, fresh FROM sessions ORDER BY conversation")?;
        Ok(rows.query_map([], |row| Ok(ArchivedSession { conversation: row.get(0)?, session: row.get(1)?, fresh: row.get(2)? }))?.collect::<rusqlite::Result<_>>()?)
    }

    pub(super) fn import_chat(&self, ArchivedChat { messages, sessions }: &ArchivedChat) -> Result<()> {
        self.file.change(|| {
            self.db().execute_batch("DELETE FROM messages; DELETE FROM sessions; DELETE FROM runs WHERE ended_at IS NOT NULL;")?;
            for message in messages {
                self.say(message, None)?;
            }
            for ArchivedSession { conversation, session, fresh } in sessions {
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
