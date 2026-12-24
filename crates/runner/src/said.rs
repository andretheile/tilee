//! What the runner says to a person: each sentence with its code, from which the page makes its own in its language.
//!
//! How to add one: give it a code under the heading of its part, make it with [`say!`], and add the page's sentence for
//! the code, with its German, in `shell/src/i18n/said-table.ts` and `de.ts`.

use tilee_rules::said::Table;

pub const RUNNER: Table = tilee_rules::table! {
    // --- Secrets -----------------------------------------------------------------------------------
    "secret.not_stored": "The value of {name} was not stored: {reason}.",
    "secret.value_empty": "the value is empty",
    "secret.value_too_large": "the value is larger than 8 KB",
    "secret.value_nul": "the value contains a NUL character",
    "secret.not_decrypted": "The value of {name} could not be decrypted with this workspace's key, which changes when the workspace restarts. Reload the page and enter it again.",
    "secret.not_set": "{name} was not set.",
    "secret.too_many": "This workspace keeps at most {n} secrets; delete one first. Nothing was stored.",

    // --- Going back to an earlier version -----------------------------------------------------------
    "restore.no_commit": "commit {sha} does not exist in the workspace repository",
    "restore.matches": "The board already matches {sha}; nothing to restore.",
    "restore.widget.not_changed": "commit {sha} did not change widgets/{name}/",
    "restore.widget.no_version": "widgets/{name}/ has no version at or before commit {sha}",
    "restore.widget.not_a_folder": "widgets/{path}/ is not a folder in commit {sha}",
    "restore.widget.matches": "{title} already matches {sha}; nothing to restore.",
    "restore.widget.unplaced": "Restore {title} from {when} ({sha}). Its tile could not be placed: board.json is not a board to add to.",

    // --- Taking tiles, and updating them ------------------------------------------------------------
    "take.no_name": "There is no free name for {name}: widgets/{name}/ and the next 49 names are taken.",
    "take.memory_there": "The board has this tile already, or it was taken off the board and waits under +: widgets/{name}/.",
    "take.failed": "The tile could not be added: {error}",
    "take.unplaced": "{title} was added, but its tile could not be placed: board.json is not a board to add to.",
    "update.no_tile": "There is no tile widgets/{name}/ in the workspace now, so nothing was updated.",
    "update.no_source": "widgets/{name}/ has no record of being taken from this source now, so nothing was updated.",
    "update.changed": "widgets/{name}/ changed since the update was shown, so nothing was updated. Look at the update again.",
    "update.playbook_changed": "The instructions for the assistant of widgets/{name}/ changed since the update was shown, so nothing was updated. Look at the update again.",
    "update.failed": "The tile could not be updated: {error}",

    // --- The person's own scripts -------------------------------------------------------------------
    "script.no_tile": "There is no tile widgets/{name}/ in the workspace now.",
    "script.other_form": "The script of widgets/{name}/ was changed in the workspace into a form that this page cannot show. It keeps running; change it there.",
    "script.changed": "The script changed since you opened it, so yours was not saved. Copy what you wrote, open it again and put it in there.",
    "script.failed": "The script could not be saved: {error}",

    // --- A tile's instructions for the assistant ----------------------------------------------------
    "playbook.no_tile": "There is no tile widgets/{name}/ in the workspace now, so its instructions for the assistant were not switched on.",
    "playbook.changed": "The instructions for the assistant of widgets/{name}/ changed in the workspace meanwhile, so nothing was switched on. Look at them again.",
    "playbook.failed": "The instructions for the assistant could not be switched: {error}",

    // --- Where the tiles are, and the look ----------------------------------------------------------
    "edit.kept": "Kept {widgets}, which the builder pinned a moment ago.",
    "edit.left_out": "Left out {widgets}: no longer in the workspace.",
    "edit.board_invalid_json": "board.json is not valid JSON right now ({error}), so the change was not saved; the builder has to repair the file first",
    "edit.board_not_object": "board.json is not a JSON object right now, so the change was not saved; the builder has to repair the file first",
    "edit.cannot_read": "{file} cannot be read right now ({error}), so the change was not saved",
    "edit.not_a_file": "{file} is not a regular file right now, so the change was not saved; the builder has to repair it first",
};

/// One of the runner's sentences: `say!("secret.not_set", name = name)`.
macro_rules! say {
    ($code:literal $(, $name:ident = $value:expr)* $(,)?) => {
        tilee_rules::sentence!($crate::said::RUNNER, $code $(, $name = $value)*)
    };
}
pub(crate) use say;
