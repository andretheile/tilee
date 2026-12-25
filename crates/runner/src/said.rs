//! What the runner says to a person: each sentence with its code, from which the page makes its own in its language.
//!
//! How to add one: give it a code under the heading of its part, make it with [`say!`], and add the page's sentence for
//! the code, with its German, in `shell/src/i18n/said-table.ts` and `de.ts`.

use tilee_rules::said::Table;

pub const RUNNER: Table = tilee_rules::table! {
    // --- The agents, and how each is signed in -------------------------------------------------------
    "agent.not_installed": "{agent} is not installed in this workspace.",
    "agent.no_answer": "{agent} did not answer in time.",
    "agent.unreadable": "Could not read the login state of {agent}.",
    "agent.not_checked": "Could not be checked.",
    "agent.not_signed_in": "Not signed in.",
    "agent.long_lived_token": "Signed in with a long-lived token from the environment.",
    "agent.needs_sign_in": "Its last run asked for a sign-in instead of answering. Connect it again.",
    "agent.login_may_have_ended": "The login may have ended; sign in again.",
    "agent.antigravity.link": "The login of the Antigravity CLI is behind a link, which the runner does not follow. Sign out and connect it again.",
    "agent.antigravity.not_own": "The login file of the Antigravity CLI does not belong to its user. Sign out and connect it again.",
    "agent.antigravity.too_big": "The login file of the Antigravity CLI is too big to be a login. Sign out and connect it again.",
    "agent.antigravity.unknown": "The login file of the Antigravity CLI is not in a form the runner knows, so it cannot tell whether it is signed in. Sign out and connect it again.",
    "agent.copilot.link": "The state file of GitHub Copilot CLI is behind a link, which the runner does not follow. Sign out and connect it again.",
    "agent.copilot.not_own": "The state file of GitHub Copilot CLI does not belong to its user. Sign out and connect it again.",
    "agent.copilot.user_without_token": "GitHub Copilot CLI names an account but keeps no login in its file, so the runner cannot tell whether it is signed in. Sign out and connect it again.",
    "agent.copilot.unknown": "The state file of GitHub Copilot CLI is not in a form the runner knows, so it cannot tell whether it is signed in. Sign out and connect it again.",
    "agent.opencode.no_key": "OpenCode has no API key yet. Put one in from a terminal of the workspace: opencode auth login, as the user opencode.",

    // --- A guided sign-in ---------------------------------------------------------------------------
    "login.in_terminal": "Sign in from a terminal in the workspace instead, as the user {user}, with the CLI's own sign-in; Settings, Your AI, says at its foot how to open one.",
    "login.not_confirmed": "The guided sign-in for {agent} is not confirmed yet.",
    "login.time_limit_minutes": "The sign-in took longer than {n} minute and was stopped.|The sign-in took longer than {n} minutes and was stopped.",
    "login.no_link": "{agent} did not show a sign-in link.",
    "login.no_shown_link": "{agent} did not show a sign-in link that can be shown here.",
    "login.host_not_allowed": "{agent} showed a sign-in link to a site that is not one of its vendor's sign-in sites, so it is not shown.",
    "login.code_refused": "{agent} did not accept the code. Each sign-in link takes one code: start the sign-in again.",
    "login.terminal_failed": "The sign-in could not be started ({error}).",
    "login.signed_in": "Signed in to {agent}.",
    "login.not_confirmed_after": "{agent} said the sign-in worked, but it could not be confirmed. Start the sign-in again.",
    "login.cli_stopped": "The sign-in did not finish: {agent} was stopped.",
    "login.cli_exit": "The sign-in did not finish: {agent} exited with code {code}.",
    "login.hint.codex": "Device code sign-in has to be turned on in your ChatGPT security settings first.",
    "login.hint.copilot": "Use a GitHub account with a Copilot plan; an organisation that gives you Copilot must allow Copilot CLI.",
    "login.stopped_cancelled": "The sign-in was cancelled.",
    "login.restarting": "The sign-in was stopped because the workspace is restarting.",
    "login.not_waiting": "This sign-in is not waiting for a code.",
    "login.busy": "Another sign-in is still running in this workspace; finish or cancel it first.",
    "login.no_such_agent": "There is no agent called \"{agent}\".",
    "login.no_such_sign_in": "No such sign-in is waiting for a code.",
    "login.code_again": "{reason} Paste it again.",
    "login.code_exhausted": "{reason} The sign-in was stopped after {n} attempts; start it again.",

    // --- Signing out, also when the time to stay signed in is up -------------------------------------
    "logout.exit_but_out": "{agent}'s sign-out exited with code {code}, but it is signed out now.",
    "logout.no_command": "{agent} has no sign-out command the runner can use; sign out in a terminal, as the user {user}.",
    "logout.missing": "{agent} is not installed in this workspace.",
    "access.no_sign_out_left": "Its time to stay signed in has ended, but {agent} has no sign-out the runner can run: a login it has stays in the workspace until you sign out in a terminal, as the user {user}.",
    "access.missing_left": "Its time to stay signed in has ended, but {agent} is not installed, so it could not be signed out. A login it left in /home/{user} stays until removed in a terminal, as the user {user}.",

    // --- A run of an agent --------------------------------------------------------------------------
    "run.stopped": "The run was stopped.",
    "run.time_limit_minutes": "The run was stopped after the time limit of {n} minute.|The run was stopped after the time limit of {n} minutes.",
    "run.needs_sign_in": "{agent} is not signed in: it asked for a sign-in instead of answering. Connect it again on the board.",
    "run.cli_not_started": "{agent} could not be started: {error}",
    "run.cli_missing": "{agent} could not be started: {command} is not installed",
    "run.cli_signal": "{agent} was stopped by {signal}",
    "run.cli_signal_output": "{agent} was stopped by {signal}: {output}",
    "run.cli_no_result": "{agent} ended without a result",
    "run.cli_no_result_output": "{agent} ended without a result: {output}",
    "run.cli_exit": "{agent} exited with code {code}",
    "run.cli_exit_output": "{agent} exited with code {code}: {output}",
    "run.not_bridged": "This version of {agent} did not use its separate environment, so its file tools would have acted with its own rights. The run was stopped; the workspace needs an image that knows this version.",
    "run.superseded": "The hub went on to the next run, so this one was stopped.",
    "run.restarting": "The workspace is restarting; the run did not start.",
    "run.earlier_not_stopped.builder": "The earlier builder run in this workspace could not be stopped, so this one did not start. Send it again in a moment.",
    "run.earlier_not_stopped.assistant": "The earlier assistant run in this workspace could not be stopped, so this one did not start. Send it again in a moment.",
    "run.repo_file": "The run did not start: the workspace holds {file}, which would make {agent} start a program of the workspace as itself, with its login at hand. Remove the file (a builder run of another agent can, or a terminal in the workspace), then send the message again.",
    "run.processes_left": "The run did not start: processes of {user} from before are still there ({error}).",
    "run.settings_failed": "The run did not start: {agent}'s settings could not be set ({error}).",
    "run.memory_not_kept": "The run did not start: the assistant's notes folder (memory/) is not the runner's, and it could not be put right ({error}). Nothing was written into it.",

    // --- How much of the internet a run has ---------------------------------------------------------
    "internet.impossible.off": "{agent} cannot switch its web tools off in this workspace, so this run did not start. Choose another agent, or set its internet to \"{lowest}\" or more in Settings, Models and internet.",
    "internet.impossible.search": "{agent} cannot search without also opening pages in this workspace, so this run did not start. Choose another agent, or set its internet to \"{lowest}\" or more in Settings, Models and internet.",
    "internet.impossible.sites": "{agent} cannot limit pages to your sites in this workspace, so this run did not start. Choose another agent, or set its internet to \"{lowest}\" or more in Settings, Models and internet.",
    "internet.impossible.open": "{agent} cannot open pages in this workspace, so this run did not start. Choose another agent, or set its internet to \"{lowest}\" or more in Settings, Models and internet.",
    "internet.reduced.search.off": "{agent} cannot search without also opening pages; this run has no web access.",
    "internet.reduced.sites.off": "{agent} cannot limit pages to your sites; this run has no web access.",
    "internet.reduced.sites.search": "{agent} cannot limit pages to your sites; this run searches only.",
    "internet.reduced.open.off": "{agent} cannot open pages; this run has no web access.",
    "internet.reduced.open.search": "{agent} cannot open pages; this run searches only.",
    "internet.reduced.open.sites": "{agent} cannot open pages; this run searches and opens pages on your sites only.",

    // --- What a run does now ------------------------------------------------------------------------
    "activity.working": "Working",
    "activity.using_connector": "Using {connector} ({tool})",
    "activity.editing": "Editing {file}",
    "activity.editing_files": "Editing files",
    "activity.editing_n": "Editing {n} files",
    "activity.reading": "Reading {what}",
    "activity.reading_files": "Reading files",
    "activity.running": "Running {command}",
    "activity.running_command": "Running a command",
    "activity.searching": "Searching for {what}",
    "activity.searching_workspace": "Searching the workspace",
    "activity.searching_web_for": "Searching the web for {query}",
    "activity.searching_web": "Searching the web",
    "activity.reading_page": "Reading a web page",
    "activity.delegating": "Delegating: {task}",
    "activity.delegating_helper": "Delegating to a helper",
    "activity.plan": "Updating its plan",
    "activity.using": "Using {tool}",
    "activity.fetching_file": "Fetching the attached file",
    "activity.fetching_files": "Fetching the {n} attached files",

    // --- An agent that may not go on ----------------------------------------------------------------
    "access.not_known_yet": "The runner does not know yet how long {agent} may stay signed in: it has no record of it, and the hub has not answered. The run was not started.",
    "access.not_known": "The runner does not know how long {agent} may stay signed in: its record could not be read and the hub has not answered yet. The run was not started.",
    "access.ended": "The time {agent} stays signed in ended at {at}, so the run was not started. Sign in again in Settings, Your AI.",
    "access.paused_until": "{agent} is paused until {until}, so the run was not started.",
    "access.paused_resume": "{agent} is paused until you resume it, so the run was not started.",
    "access.stopped_paused": "Stopped because {agent} was paused.",
    "access.stopped_time": "Stopped because the time {agent} stays signed in has ended; it is being signed out.",
    "access.stopped_signed_out": "Stopped because {agent} was signed out.",

    // --- Secrets -----------------------------------------------------------------------------------
    "secret.not_stored": "The value of {name} was not stored: {reason}.",
    "secret.value_empty": "the value is empty",
    "secret.value_too_large": "the value is larger than 8 KB",
    "secret.value_nul": "the value contains a NUL character",
    "secret.not_decrypted": "The value of {name} could not be decrypted with this workspace's key, which changes when the workspace restarts. Reload the page and enter it again.",
    "secret.not_set": "{name} was not set.",
    "secret.too_many": "This workspace keeps at most {n} secrets; delete one first. Nothing was stored.",

    // --- The scripts of tiles -----------------------------------------------------------------------
    "refresh.time_limit": "stopped after the {n} s time limit",
    "refresh.could_not_start": "could not start: {error}",
    "refresh.signal": "ended by {signal}",
    "refresh.exit": "exited with code {code}",
    "refresh.missing_one": "It ran without {names}, which is not set.",
    "refresh.missing_many": "It ran without {names}, which are not set.",

    // --- Connecting a service -----------------------------------------------------------------------
    "code.not_decrypted": "The code could not be decrypted.",
    "connect.time_limit_minutes": "The connection took longer than {n} minute and was stopped.|The connection took longer than {n} minutes and was stopped.",
    "connect.launch_failed": "The connect script could not be started ({error}).",
    "connect.not_executable": "The connect script could not be started: it is not executable (chmod +x).",
    "connect.not_found": "The connect script could not be started: it or its interpreter (#! line) was not found.",
    "connect.no_shebang": "The connect script could not be started: it has no #! line.",
    "connect.not_https": "The connect script showed a link that is not an https address, so it is not shown.",
    "connect.not_waiting": "This connection is not waiting for a code.",
    "connect.no_such_connection": "No such connection is waiting for a code.",
    "connect.code_again": "{reason} Paste it again.",
    "connect.code_exhausted": "{reason} The connection was stopped after {n} attempts; start it again.",
    "connect.stopped_cancelled": "The connection was cancelled.",
    "connect.restarting": "The connection was stopped because the workspace is restarting.",
    "connect.connected": "Connected.",
    "connect.failed_signal": "The connection did not succeed: the connect script was stopped by {signal}.",
    "connect.failed_exit": "The connection did not succeed: the connect script exited with code {code}.",
    "connect.done_but_signal": "The connect script said it was done, but was stopped by {signal}; nothing was stored.",
    "connect.done_but_exit": "The connect script said it was done, but exited with code {code}; nothing was stored.",
    "connect.ended_signal": "The connect script was stopped by {signal} before it was done.",
    "connect.ended_signal_output": "The connect script was stopped by {signal} before it was done: {output}",
    "connect.ended_exit": "The connect script exited with code {code} before it was done.",
    "connect.ended_exit_output": "The connect script exited with code {code} before it was done: {output}",
    "connect.workspace_restarting": "The workspace is restarting; try again in a moment.",
    "connect.busy": "Another connection is still running in this workspace; finish or cancel it first.",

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
    "edit.builder_commits": "The builder run that is going commits it when it ends.",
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
