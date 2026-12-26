//! What the gallery has of an account that is deleted.

use tilee_kit::{Answer, Everyone};

/// Takes an account out of the gallery, in the change that deletes it. What it offered goes with its row. Of what it
/// proposed to the product's gallery only what was sent stays, as the record of what that got: the idea, its hash and its
/// pull request, but nothing of whose it was.
pub fn forget(everyone: &Everyone<'_>, account: &str) -> Answer<()> {
    for sql in [
        // Who acted for an account that stays is not named there any more, but that account itself.
        "UPDATE library_versions SET offered_by = (SELECT user_id FROM library_entries e WHERE e.id = entry_id) WHERE offered_by = ?",
        "UPDATE look_offers SET offered_by = user_id WHERE offered_by = ?",
        "UPDATE gallery_proposals SET made_by = COALESCE(user_id, '') WHERE made_by = ?",
        "DELETE FROM gallery_proposals WHERE user_id = ? AND state IN ('waiting', 'declined', 'refused')",
        "UPDATE gallery_proposals SET user_id = NULL, handle = '', entry_id = NULL, made_by = '', files = '[]',
           project = CASE WHEN project IS NOT NULL THEN json_set(project, '$.files', json('[]')) END WHERE user_id = ?",
    ] {
        everyone.db().execute(sql, [account])?;
    }
    Ok(())
}
