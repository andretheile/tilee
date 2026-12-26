//! Which handles a new account may have.

use rusqlite::params;
use tilee_rules::addresses::Handle;
use tilee_storage::{Everyone, Result, Text};

use super::Refusal;

/// Why no new account can have a handle. The one that an open invitation is for is taken, but not for that
/// invitation (`invite`). So is that of a workspace that a machine still has, so that a new account never meets
/// what another left there: only an invitation for this very handle and an administrator (`listed`) can say that
/// the workspace is the new account's own.
pub(crate) fn handle_problem(everyone: &Everyone<'_>, handle: &str, invite: Option<&str>, listed: bool) -> Result<Option<Refusal>> {
    match Handle::try_from(handle) {
        Err(_) => return Ok(Some(Refusal::Invalid)),
        Ok(handle) if !handle.is_for_accounts() => return Ok(Some(Refusal::Reserved)),
        Ok(_) => {}
    }
    let mut taken = everyone.db().prepare_cached(
        "WITH invited AS (SELECT hash FROM invites WHERE handle = ?1 AND used_at IS NULL AND withdrawn_at IS NULL AND expires_at > ?2)
         SELECT EXISTS (SELECT 1 FROM users WHERE handle = ?1)
           OR EXISTS (SELECT 1 FROM account_deletions WHERE handle = ?1)
           OR EXISTS (SELECT 1 FROM invited WHERE hash IS NOT ?3)
           OR NOT (?4 OR EXISTS (SELECT 1 FROM invited WHERE hash = ?3)) AND EXISTS (SELECT 1 FROM listed_workspaces WHERE handle = ?1)",
    )?;
    let taken = taken.query_one(params![handle, Text(everyone.now()), invite, listed], |row| row.get(0))? || everyone.was_deleted(handle)?;
    Ok(taken.then_some(Refusal::Taken))
}
