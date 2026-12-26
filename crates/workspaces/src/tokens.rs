//! The tokens that workspaces come with, and whether one is believed when it says how it runs.

use std::sync::Arc;

use rusqlite::OptionalExtension as _;
use tilee_kit::{Answer, Everyone, Kit, Refusal, Time, secrets};
use tilee_rules::provisioning::WorkspaceToken;
use tilee_storage::{Text, WorkspaceMode};

use crate::Lines;

/// News: what [`Workspaces::believed_since`](crate::Workspaces::believed_since) says of the account may be something else
/// now: its workspace has another token or none, or whoever made it said that it can be believed.
#[derive(Clone, Debug, PartialEq)]
pub struct Trusted {
    pub account: Arc<str>,
}

#[derive(Clone)]
pub(crate) struct Tokens {
    kit: Arc<Kit>,
    lines: Lines,
}

impl Tokens {
    pub fn new(kit: &Arc<Kit>, lines: &Lines) -> Self {
        Self { kit: Arc::clone(kit), lines: lines.clone() }
    }

    /// The same as [`make`], and whoever is connected with the one before is no longer.
    pub fn make(&self, everyone: &Everyone<'_>, account: &str) -> Answer<WorkspaceToken> {
        let token = make(everyone, account, Whose::Servers)?;
        self.changed(everyone, account);
        token.as_str().try_into().map_err(|_| Refusal::impossible("a token that no workspace would take"))
    }

    /// Makes one for the workspace of the person's own. What was said of the one that they had before counts no longer.
    pub(crate) fn make_own(&self, everyone: &Everyone<'_>, person: &str) -> Answer<String> {
        let token = make(everyone, person, Whose::Persons)?;
        mark(everyone, person, false)?;
        self.changed(everyone, person);
        Ok(token)
    }

    /// Ends whichever token the account's workspace has, and what was said of that workspace.
    pub(crate) fn end_any(&self, everyone: &Everyone<'_>, account: &str) -> Answer<()> {
        let had_one = everyone.end_workspace_token(account, None)?;
        if mark(everyone, account, false)? || had_one {
            self.changed(everyone, account);
        }
        Ok(())
    }

    /// Ends the token of the account's workspace, while it is the one with this hash.
    pub fn end(&self, everyone: &Everyone<'_>, account: &str, hash: &str) -> Answer<()> {
        if everyone.end_workspace_token(account, Some(hash))? {
            self.changed(everyone, account);
        }
        Ok(())
    }

    /// Whoever made the workspace says that it runs with separate users.
    pub fn trust(&self, everyone: &Everyone<'_>, account: &str) -> Answer<()> {
        if mark(everyone, account, true)? {
            self.tell(everyone, account);
        }
        Ok(())
    }

    fn changed(&self, everyone: &Everyone<'_>, account: &str) {
        let (lines, id) = (self.lines.clone(), account.to_owned());
        everyone.after(move || lines.end(&id));
        self.tell(everyone, account);
    }

    fn tell(&self, everyone: &Everyone<'_>, account: &str) {
        let (kit, account) = (Arc::clone(&self.kit), account.into());
        everyone.after(move || kit.tell(&Trusted { account }));
    }
}

/// Who runs the workspace that a token is for.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Whose {
    Servers,
    Persons,
}

/// Makes a token for the account's workspace, in the place of the one it has. Nobody but who asked ever has it: its hash is
/// kept.
pub(crate) fn make(everyone: &Everyone<'_>, account: &str, whose: Whose) -> Answer<String> {
    let token = format!("bw_{}", secrets::random_secret());
    match everyone.set_workspace_token(account, &secrets::hash(&token), whose == Whose::Persons)? {
        true => Ok(token),
        false => Err(Refusal::impossible("a token for an account that is not there")),
    }
}

/// Notes that whoever made the workspace says that it runs with separate users, or no longer. Whether that is new.
pub(crate) fn mark(everyone: &Everyone<'_>, account: &str, is_separate: bool) -> Answer<bool> {
    let changed = if is_separate {
        let mark = "INSERT INTO separate_users (user_id, marked_at) SELECT id, ?2 FROM users WHERE id = ?1 ON CONFLICT DO NOTHING";
        everyone.db().prepare_cached(mark)?.execute((account, Text(everyone.now())))?
    } else {
        everyone.db().execute("DELETE FROM separate_users WHERE user_id = ?", [account])?
    };
    Ok(changed > 0)
}

/// Since when it counts that the workspace itself says that it runs with separate users; `None` when it does not count.
pub(crate) fn believed_since(everyone: &Everyone<'_>, account: &str) -> Answer<Option<Time>> {
    let mut since = everyone.db().prepare_cached(
        "SELECT t.created_at FROM workspace_tokens t JOIN users u ON u.id = t.user_id
         WHERE u.id = ?1 AND (u.workspace_mode = ?2 OR EXISTS (SELECT 1 FROM separate_users WHERE user_id = ?1))",
    )?;
    let since: Option<Text> = since.query_one((account, WorkspaceMode::Byo), |row| row.get(0)).optional()?;
    Ok(since.map(|Text(at)| at))
}
