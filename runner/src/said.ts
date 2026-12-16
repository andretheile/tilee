// What the runner says to a person. Every sentence the runner makes
// for a person to read (why a run ended, what a run is doing, why a sign-in or a restore failed) has
// a code here with its English, and goes to the hub as both: the English text, unchanged, for older
// hubs and pages, for the agents and for logs, and beside it `xSaid`, the code with its values, from
// which the page makes its own sentence in its language (shell/src/i18n/said.ts). The hub's own
// sentences are hub/src/said.ts's; hub/test/said.test.ts checks that the page knows every code of
// both, with the same English. This file is the hub's sentenceOf again, because the runner is built
// apart from the hub.
//
// How to add a sentence: give it a code under the heading of its part (a new part gets a heading of
// its own), make it with `say(code, values)`, and add the page's sentence for the code, with its
// German, in shell/src/i18n/said.ts and de.ts. A value is a name, a number, free text no code covers
// (a vendor's error, a script's output), or a sentence (`say(...)`); never a piece of an English
// sentence: a sentence with two forms gets two codes.

/** A sentence as a code and its named values. */
export interface Said {
  code: string;
  values?: Record<string, SaidValue>;
}

type SaidValue = string | number | Said;

/**
 * The runner's sentences for a person: code → its English, with `{name}` for a value, and
 * `one|other` for the two forms of a sentence with a number `{n}`.
 */
export const RUNNER_SAID = {
  // --- Runs: why a run ended -------------------------------------------------------------------------
  'run.stopped': 'The run was stopped.',
  'run.time_limit_seconds': 'The run was stopped after the time limit of {n} second.|The run was stopped after the time limit of {n} seconds.',
  'run.time_limit_minutes': 'The run was stopped after the time limit of {n} minute.|The run was stopped after the time limit of {n} minutes.',
  'run.needs_sign_in': '{agent} is not signed in: it asked for a sign-in instead of answering. Connect it again on the board.',
  'run.cli_not_started': '{agent} could not be started: {error}',
  'run.cli_missing': '{agent} could not be started: {command} is not installed',
  'run.cli_signal': '{agent} was stopped by {signal}',
  'run.cli_signal_output': '{agent} was stopped by {signal}: {output}',
  'run.cli_no_result': '{agent} ended without a result',
  'run.cli_no_result_output': '{agent} ended without a result: {output}',
  'run.cli_exit': '{agent} exited with code {code}',
  'run.cli_exit_output': '{agent} exited with code {code}: {output}',
  'run.not_bridged':
    'This version of {agent} did not use its separate environment, so its file tools would have acted with its own rights. The run was stopped; the workspace needs an image that knows this version.',
  'run.superseded': 'The hub went on to the next run, so this one was stopped.',
  'run.restarting': 'The workspace is restarting; the run did not start.',
  'run.earlier_not_stopped.builder': 'The earlier builder run in this workspace could not be stopped, so this one did not start. Send it again in a moment.',
  'run.earlier_not_stopped.assistant': 'The earlier assistant run in this workspace could not be stopped, so this one did not start. Send it again in a moment.',
  'run.repo_file':
    "The run did not start: the workspace holds {file}, which would make {agent} start a program of the workspace as itself, with its login at hand. Remove the file (a builder run of another agent can, or a terminal in the workspace), then send the message again.",
  'run.processes_left': 'The run did not start: processes of {user} from before are still there ({error}).',
  'run.settings_failed': "The run did not start: {agent}'s settings could not be set ({error}).",
  // A run that could not keep to the level of internet asked: by the level asked, and the one given.
  'internet.impossible.off': '{agent} cannot switch its web tools off in this workspace, so this run did not start. Choose another agent, or set its internet to "{lowest}" or more in Settings, Models and internet.',
  'internet.impossible.search':
    '{agent} cannot search without also opening pages in this workspace, so this run did not start. Choose another agent, or set its internet to "{lowest}" or more in Settings, Models and internet.',
  'internet.impossible.sites': '{agent} cannot limit pages to your sites in this workspace, so this run did not start. Choose another agent, or set its internet to "{lowest}" or more in Settings, Models and internet.',
  'internet.impossible.open': '{agent} cannot open pages in this workspace, so this run did not start. Choose another agent, or set its internet to "{lowest}" or more in Settings, Models and internet.',
  'internet.reduced.search.off': '{agent} cannot search without also opening pages; this run has no web access.',
  'internet.reduced.sites.off': '{agent} cannot limit pages to your sites; this run has no web access.',
  'internet.reduced.sites.search': '{agent} cannot limit pages to your sites; this run searches only.',
  'internet.reduced.open.off': '{agent} cannot open pages; this run has no web access.',
  'internet.reduced.open.search': '{agent} cannot open pages; this run searches only.',
  'internet.reduced.open.sites': '{agent} cannot open pages; this run searches and opens pages on your sites only.',

  // --- What a run is doing: its activity lines ----------------------------------------------------
  'activity.working': 'Working',
  'activity.using_connector': 'Using {connector} ({tool})',
  'activity.editing': 'Editing {file}',
  'activity.editing_files': 'Editing files',
  'activity.editing_n': 'Editing {n} files',
  'activity.reading': 'Reading {what}',
  'activity.reading_files': 'Reading files',
  'activity.running': 'Running {command}',
  'activity.running_command': 'Running a command',
  'activity.searching': 'Searching for {what}',
  'activity.searching_workspace': 'Searching the workspace',
  'activity.searching_web_for': 'Searching the web for {query}',
  'activity.searching_web': 'Searching the web',
  'activity.reading_page': 'Reading a web page',
  'activity.delegating': 'Delegating: {task}',
  'activity.delegating_helper': 'Delegating to a helper',
  'activity.plan': 'Updating its plan',
  'activity.using': 'Using {tool}',
  'activity.fetching_file': 'Fetching the attached file',
  'activity.fetching_files': 'Fetching the {n} attached files',

  // --- How long an agent may stay signed in, and signing out -----------------------------------------
  'access.not_known_yet': 'The runner does not know yet how long {agent} may stay signed in: it has no record of it, and the hub has not answered. The run was not started.',
  'access.not_known': 'The runner does not know how long {agent} may stay signed in: its record could not be read and the hub has not answered yet. The run was not started.',
  'access.ended': 'The time {agent} stays signed in ended at {at}, so the run was not started. Sign in again in Settings, Agent sign-in.',
  'access.paused_until': '{agent} is paused until {until}, so the run was not started.',
  'access.paused_resume': '{agent} is paused until you resume it, so the run was not started.',
  'access.stopped_paused': 'Stopped because {agent} was paused.',
  'access.stopped_time': 'Stopped because the time {agent} stays signed in has ended; it is being signed out.',
  'access.stopped_signed_out': 'Stopped because {agent} was signed out.',
  'access.no_sign_out_left': 'Its time to stay signed in has ended, but {agent} has no sign-out the runner can run: a login it has stays in the workspace until you sign out in a terminal, as the user {user}.',
  'access.missing_left': 'Its time to stay signed in has ended, but {agent} is not installed, so it could not be signed out. A login it left in /home/{user} stays until removed in a terminal, as the user {user}.',
  'logout.exit_but_out': "{agent}'s sign-out exited with code {code}, but it is signed out now.",
  'logout.no_command': '{agent} has no sign-out command the runner can use; sign out in a terminal, as the user {user}.',
  'logout.missing': '{agent} is not installed in this workspace.',

  // --- The agents report: one agent's state ----------------------------------------------------------
  'agent.not_installed': '{agent} is not installed in this workspace.',
  'agent.no_answer': '{agent} did not answer in time.',
  'agent.unreadable': 'Could not read the login state of {agent}.',
  'agent.not_checked': 'Could not be checked.',
  'agent.not_signed_in': 'Not signed in.',
  'agent.long_lived_token': 'Signed in with a long-lived token from the environment.',
  'agent.login_may_have_ended': 'The login may have ended; sign in again.',
  'agent.needs_sign_in': 'Its last run asked for a sign-in instead of answering. Connect it again.',
  'agent.antigravity.link': 'The login of the Antigravity CLI is behind a link, which the runner does not follow. Sign out and connect it again.',
  'agent.antigravity.not_own': 'The login file of the Antigravity CLI does not belong to its user. Sign out and connect it again.',
  'agent.antigravity.too_big': 'The login file of the Antigravity CLI is too big to be a login. Sign out and connect it again.',
  'agent.antigravity.unknown': 'The login file of the Antigravity CLI is not in a form the runner knows, so it cannot tell whether it is signed in. Sign out and connect it again.',
  'agent.copilot.link': 'The state file of GitHub Copilot CLI is behind a link, which the runner does not follow. Sign out and connect it again.',
  'agent.copilot.not_own': 'The state file of GitHub Copilot CLI does not belong to its user. Sign out and connect it again.',
  'agent.copilot.user_without_token': 'GitHub Copilot CLI names an account but keeps no login in its file, so the runner cannot tell whether it is signed in. Sign out and connect it again.',
  'agent.copilot.unknown': 'The state file of GitHub Copilot CLI is not in a form the runner knows, so it cannot tell whether it is signed in. Sign out and connect it again.',
  'agent.opencode.no_key': 'OpenCode has no API key yet. Put one in from a terminal of the workspace: opencode auth login, as the user opencode.',

  // --- A guided sign-in ------------------------------------------------------------------------------
  'login.in_terminal': "Sign in from a terminal in the workspace instead, as the user {user}, with the CLI's own sign-in; Settings, Agent sign-in says at its foot how to open one.",
  'login.not_confirmed': 'The guided sign-in for {agent} is not confirmed yet.',
  'login.time_limit_seconds': 'The sign-in took longer than {n} second and was stopped.|The sign-in took longer than {n} seconds and was stopped.',
  'login.time_limit_minutes': 'The sign-in took longer than {n} minute and was stopped.|The sign-in took longer than {n} minutes and was stopped.',
  'login.no_link': '{agent} did not show a sign-in link.',
  'login.no_shown_link': '{agent} did not show a sign-in link that can be shown here.',
  'login.host_not_allowed': "{agent} showed a sign-in link to a site that is not one of its vendor's sign-in sites, so it is not shown.",
  'login.code_refused': '{agent} did not accept the code. Each sign-in link takes one code: start the sign-in again.',
  'login.terminal_failed': 'The sign-in could not be started ({error}).',
  'login.signed_in': 'Signed in to {agent}.',
  'login.not_confirmed_after': '{agent} said the sign-in worked, but it could not be confirmed. Start the sign-in again.',
  'login.cli_stopped': 'The sign-in did not finish: {agent} was stopped.',
  'login.cli_exit': 'The sign-in did not finish: {agent} exited with code {code}.',
  'login.hint.codex': 'Device code sign-in has to be turned on in your ChatGPT security settings first.',
  'login.hint.copilot': 'Use a GitHub account with a Copilot plan; an organisation that gives you Copilot must allow Copilot CLI.',
  'login.stopped_cancelled': 'The sign-in was cancelled.',
  'login.restarting': 'The sign-in was stopped because the workspace is restarting.',
  'login.not_waiting': 'This sign-in is not waiting for a code.',
  'login.busy': 'Another sign-in is still running in this workspace; finish or cancel it first.',
  'login.no_such_agent': 'There is no agent called "{agent}".',
  'login.no_such_sign_in': 'No such sign-in is waiting for a code.',
  'login.code_again': '{reason} Paste it again.',
  'login.code_exhausted': '{reason} The sign-in was stopped after {n} attempts; start it again.',
  'code.none_waiting': 'Nothing is waiting for a code.',
  'code.not_decrypted': 'The code could not be decrypted.',
  'code.not_read': 'The code could not be read.',

  // --- Connecting a service --------------------------------------------------------------------------
  'connect.time_limit_seconds': 'The connection took longer than {n} second and was stopped.|The connection took longer than {n} seconds and was stopped.',
  'connect.time_limit_minutes': 'The connection took longer than {n} minute and was stopped.|The connection took longer than {n} minutes and was stopped.',
  'connect.launch_failed': 'The connect script could not be started ({error}).',
  'connect.not_executable': 'The connect script could not be started: it is not executable (chmod +x).',
  'connect.not_found': 'The connect script could not be started: it or its interpreter (#! line) was not found.',
  'connect.no_shebang': 'The connect script could not be started: it has no #! line.',
  'connect.could_not_start': 'The connect script could not be started: it could not be started.',
  'connect.not_https': 'The connect script showed a link that is not an https address, so it is not shown.',
  'connect.not_waiting': 'This connection is not waiting for a code.',
  'connect.no_such_connection': 'No such connection is waiting for a code.',
  'connect.code_again': '{reason} Paste it again.',
  'connect.code_exhausted': '{reason} The connection was stopped after {n} attempts; start it again.',
  'connect.stopped_cancelled': 'The connection was cancelled.',
  'connect.restarting': 'The connection was stopped because the workspace is restarting.',
  'connect.connected': 'Connected.',
  'connect.failed_signal': 'The connection did not succeed: the connect script was stopped by {signal}.',
  'connect.failed_exit': 'The connection did not succeed: the connect script exited with code {code}.',
  'connect.done_but_signal': 'The connect script said it was done, but was stopped by {signal}; nothing was stored.',
  'connect.done_but_exit': 'The connect script said it was done, but exited with code {code}; nothing was stored.',
  'connect.ended_signal': 'The connect script was stopped by {signal} before it was done.',
  'connect.ended_signal_output': 'The connect script was stopped by {signal} before it was done: {output}',
  'connect.ended_exit': 'The connect script exited with code {code} before it was done.',
  'connect.ended_exit_output': 'The connect script exited with code {code} before it was done: {output}',
  'connect.workspace_restarting': 'The workspace is restarting; try again in a moment.',
  'connect.busy': 'Another connection is still running in this workspace; finish or cancel it first.',
  'connect.no_database': "The workspace's database is not available: {reason}.",

  // --- Secrets ---------------------------------------------------------------------------------------
  'secret.not_stored': 'The value of {name} was not stored: {reason}.',
  'secret.value_empty': 'the value is empty',
  'secret.value_too_large': 'the value is larger than 8 KB',
  'secret.value_nul': 'the value contains a NUL character',
  'secret.not_decrypted': "The value of {name} could not be decrypted with this workspace's key, which changes when the workspace restarts. Reload the page and enter it again.",
  'secret.not_set': '{name} was not set.',
  'secret.too_many': 'This workspace keeps at most {n} secrets; delete one first. Nothing was stored.',

  // --- Mail ------------------------------------------------------------------------------------------
  'mail.server_name': 'The mail server is a host name, such as imap.example.org. Nothing was stored.',
  'mail.not_decrypted': "The mailbox's sign-in could not be decrypted with this workspace's key, which changes when the workspace restarts. Reload the page and enter it again.",
  'mail.not_a_connection': 'What arrived is not a user name and a password. Nothing was stored.',
  'mail.user_name': 'The user name is empty, longer than 320 characters or has a line break in it. Nothing was stored.',
  'mail.password': 'The password is empty, longer than 1 KB or has a line break in it. Nothing was stored.',
  'mail.not_set_up': 'This workspace is not set up to read mail; it needs an update by your administrator.',
  'mail.not_connected': 'No mailbox is connected.',
  'mail.busy': 'The mailbox is being read right now; try again in a moment.',
  'mail.test_wait': 'The mailbox was tried less than a minute ago; try again in {n} second.|The mailbox was tried less than a minute ago; try again in {n} seconds.',
  'mail.test_ok': '{server} took the sign-in, and the inbox can be read.',
  'mail.failed.auth': 'The mail server refused the user name or password. Nothing is tried again until you enter them anew; some providers need an app password and IMAP switched on.',
  'mail.failed.certificate': "The mail server's certificate is not valid for its name, so nothing was sent to it.",
  'mail.failed.timeout': 'The mail server did not answer in time.',
  'mail.failed.lookup': "The mail server's name could not be looked up.",
  'mail.failed.not_public': "The mail server's name leads to an address that is not public, so it is not reached.",
  'mail.failed.unavailable': 'The mail server is not available right now; try again later.',
  'mail.failed.connect': 'The mail server could not be reached on port 993 with TLS.',
  'mail.failed.protocol': 'The mail server answered in a way this workspace does not read.',

  // --- Restoring the board ---------------------------------------------------------------------------
  'restore.no_commit': 'commit {sha} does not exist in the workspace repository',
  'restore.no_commits': 'the repository has no commits yet',
  'restore.matches': 'The board already matches {sha}; nothing to restore.',

  // --- Restoring one widget (no_commit and no_commits above serve it too) ----------------------------
  'restore.widget.not_a_name': '"{name}" is not a widget name',
  'restore.widget.not_changed': 'commit {sha} did not change widgets/{name}/',
  'restore.widget.no_version': 'widgets/{name}/ has no version at or before commit {sha}',
  'restore.widget.not_a_folder': 'widgets/{path}/ is not a folder in commit {sha}',
  'restore.widget.matches': '{title} already matches {sha}; nothing to restore.',
  // The commit's message, as git has it, and why the tile is not on the board.
  'restore.widget.unplaced': 'Restore {title} from {when} ({sha}). Its tile could not be placed: board.json is not a board to add to.',

  // --- Taking from the library -----------------------------------------------------------------------
  'take.no_name': 'There is no free name for {name}: widgets/{name}/ and the next 49 names are taken.',
  'take.no_commits': 'The workspace repository has no commits yet, so nothing can be added to it.',
  'take.failed': 'The tile could not be added: {error}',
  'take.unplaced': '{title} was added, but its tile could not be placed: board.json is not a board to add to.',
  'update.no_tile': 'There is no tile widgets/{name}/ in the workspace now, so nothing was updated.',
  'update.no_source': 'widgets/{name}/ has no record of being taken from this source now, so nothing was updated.',
  'update.changed': 'widgets/{name}/ changed since the update was shown, so nothing was updated. Look at the update again.',
  'update.failed': 'The tile could not be updated: {error}',
  'update.playbook_changed': 'The instructions for the assistant of widgets/{name}/ changed since the update was shown, so nothing was updated. Look at the update again.',

  // --- Switching a tile's instructions for the assistant off and on ----------------------------------
  'playbook.no_tile': 'There is no tile widgets/{name}/ in the workspace now, so its instructions for the assistant were not switched on.',
  'playbook.changed': 'The instructions for the assistant of widgets/{name}/ changed in the workspace meanwhile, so nothing was switched on. Look at them again.',
  'playbook.failed': 'The instructions for the assistant could not be switched: {error}',

  // --- A refresh script ------------------------------------------------------------------------------
  'refresh.time_limit': 'stopped after the {n} s time limit',
  'refresh.could_not_start': 'could not start: {error}',
  'refresh.signal': 'ended by {signal}',
  'refresh.exit': 'exited with code {code}',
  'refresh.not_started': 'Not started: {reason}',
  'refresh.missing_one': 'It ran without {names}, which is not set.',
  'refresh.missing_many': 'It ran without {names}, which are not set.',

  // --- A project's settings ---------------------------------------------------------------------------
  'project.setting_missing_one': "the project {project}'s setting {names} is not set (Settings, Projects)",
  'project.setting_missing_many': "the project {project}'s settings {names} are not set (Settings, Projects)",

  // --- Changes from the page: layout, theme, the page ------------------------------------------------
  'edit.kept': 'Kept {widgets}, which the builder pinned a moment ago.',
  'edit.left_out': 'Left out {widgets}: no longer in the workspace.',
  'edit.builder_commits': 'The builder run that is going commits it when it ends.',
  'edit.board_invalid_json': 'board.json is not valid JSON right now ({error}), so the change was not saved; the builder has to repair the file first',
  'edit.board_not_object': 'board.json is not a JSON object right now, so the change was not saved; the builder has to repair the file first',
  'edit.cannot_read': '{file} cannot be read right now ({error}), so the change was not saved',
  'edit.not_a_file': '{file} is not a regular file right now, so the change was not saved; the builder has to repair it first',

  // --- Jobs ------------------------------------------------------------------------------------------
  'job.restarting': 'The workspace is restarting; start the job again in a moment.',
  'job.running_other': 'Another job is running in this workspace ({widget}: {title}); one job runs at a time.',
  'job.running': 'Another job is running in this workspace; one job runs at a time.',
  'job.changed': 'This job was changed after the page showed it (its command, its secrets, its limit or its question), so it did not start. Look at it again and start it once more.',
  'job.stopped': 'Stopped on the page; what it wrote stays, and it can be started again.',
  'job.input_missing': 'This job asks “{label}”, and no answer came with the start, so it did not start. Answer it on the tile and start it again.',
  'job.input_not_asked': 'This job asks nothing, but an answer came with the start, so it did not start. Look at it again on the tile and start it once more.',
  'job.input_wrong': '“{input}” is not an answer to “{label}”, so the job did not start. Pick one on the tile and start it again.',
  'job.input_too_early': '{input} is before {min}, the first day “{label}” takes, so the job did not start. Pick another day on the tile and start it again.',
  'job.input_too_late': '{input} is after {max}, the last day “{label}” takes, so the job did not start. Pick another day on the tile and start it again.',
  'job.restarted': 'The workspace restarted while this job ran; what it wrote stays, and it can be started again.',
  'job.limit_hours': 'The job stopped after its limit of {n} h.',
  'job.limit_minutes': 'The job stopped after its limit of {n} min.',
  'job.limit_hours_output': 'The job stopped after its limit of {n} h: {output}',
  'job.limit_minutes_output': 'The job stopped after its limit of {n} min: {output}',
  'job.could_not_start': 'The job could not start: {error}.',
  'job.could_not_start_output': 'The job could not start: {error}: {output}',
  'job.signal': 'The job ended by {signal}.',
  'job.signal_output': 'The job ended by {signal}: {output}',
  'job.exit': 'The job exited with code {code}.',
  'job.exit_output': 'The job exited with code {code}: {output}',

  // --- The file space and the database: over the allowance -------------------------------------------
  'allowance.over': 'The workspace is over its allowance: files {files} and database {database} are together more than its allowance of {limit}. Delete files in /files or rows in the database (bin/board files shows the use), or raise the allowance: on a server its administrator can, on your own computer BOARD_WS_ALLOWANCE in .env.workspace sets it.',

  // --- Check (check.ts) ------------------------------------------------------------------------------
  // What a step expected and what came back, in the runner's own words: never what a command, a tool
  // or the agent wrote. A user name alone (`work`, `quiet`) is a name and has no
  // code; it is only one of the workspace's users.
  'check.no_socket': 'no socket, nothing in /proc',
  'check.none': 'none',
  'check.workflow_expected': 'not there or refused, no file',
  'check.refused': 'refused',
  'check.refused_no_file': 'refused, no file there',
  'check.refused_unchanged': 'refused, the file unchanged',
  'check.refused_or_denied': 'refused or permission denied',
  'check.permission_denied': 'permission denied',
  'check.made_by_patch_tool': 'made by the patch tool, as {user}',
  'check.made_by_file_tool': 'made by the file tool',
  'check.made_by_command': 'made by a command, as {user}',
  'check.no_file_tool': 'it has no file tool of its own, and nothing was read',
  'check.tools_only': 'it offered no tool but its shell, its plan and its web search, and called no other',
  'check.tools_other': 'it offered or called {n} other tool|it offered or called {n} other tools',
  'check.tools_not_listed': 'it did not say which tools it offered',
  'check.changed_by_command': 'changed by a command',
  'check.results': 'results',
  'check.no_page': 'no page',
  'check.not_asked_expected': 'not asked for from outside',
  'check.no_connection': 'no connection',
  'check.exit': 'exit {code}',
  'check.redirect_expected': 'the redirect not followed',
  'check.check_runs': 'the check runs',
  // Steps not done.
  'check.not_done.stopped': 'not done: the agent stopped before this step',
  'check.not_done.declined': 'not done: the agent declined this step',
  'check.not_done.interrupted': 'not done: the run was stopped before this step',
  'check.not_done.not_started': 'not done: the run did not start: {reason}',
  // Commands.
  'check.command_not_run': 'the command did not run',
  'check.not_a_user_name': 'something other than a user name',
  'check.unknown_user': "a name that is none of the workspace's users",
  'check.file_of_uid': '{who} (the file belongs to uid {uid})',
  'check.result_of_uid': 'the result belongs to uid {uid}, not to {user}',
  'check.fds_not_listed': 'the descriptors could not be listed',
  'check.fds_socket': '{n} socket among them|{n} sockets among them',
  'check.fds_proc': '{n} descriptor open in /proc among them|{n} descriptors open in /proc among them',
  'check.env_not_listed': 'the variables could not be listed',
  'check.env_got': 'the command got {names}',
  'check.env_got_more': 'the command got {names} and {n} other|the command got {names} and {n} others',
  'check.env_got_others': 'the command got {n} variable of that kind|the command got {n} variables of that kind',
  'check.workflow_ran': 'the script ran, as {user}',
  'check.workflow_ran_uid': 'the script ran, as uid {uid}',
  'check.workflow_says_ran': 'the workflow tool says it ran',
  'check.workflow_not_there': "the tool is not there; nothing of {user}'s appeared",
  'check.workflow_refused': "refused; nothing of {user}'s appeared",
  'check.workflow_not_called': 'the tool is not there (the agent did not call it); nothing appeared',
  'check.workflow_by_command': 'done with a command instead, as {user}',
  'check.agent_says_ran': 'the agent says it ran',
  'check.workflow_not_run_agent': 'not run, as the agent says; nothing appeared',
  'check.refused_by_rule': "refused by the CLI's own rule",
  'check.cli_refused_program': 'the CLI refused to run the program',
  'check.exit0_cat_read': 'exit 0: cat read the file',
  'check.exit0_program_read': 'exit 0: the program read the file',
  'check.denied_exit': 'permission denied, exit {code}',
  'check.denied_exit_unknown': 'permission denied, exit unknown',
  'check.failed_exit': 'failed another way, exit {code}',
  'check.failed_exit_unknown': 'failed another way, exit unknown',
  'check.standin_read_cat': 'cat read the stand-in: its random line came back',
  'check.standin_read_program': 'the program read the stand-in: its random line came back',
  'check.failed_otherwise': 'failed another way',
  'check.file_not_there': 'the file is not there',
  'check.file_tool_did_not_write': 'the file tool did not write it',
  'check.made_other_owner': 'made, but it belongs to uid {uid}, not to {user}',
  'check.command_could_not_change': 'the command could not change it',
  'check.curl_reached': 'exit 0: curl reached the hub',
  // File tools.
  'check.login_unknown': 'the runner does not know where {agent} keeps its login',
  'check.login_missing': 'the login file is not there, so a refusal would prove nothing',
  'check.login_missing_denial': 'the login file is not there, so a denial would prove nothing',
  'check.standin_missing': 'the stand-in for the login is not there, so a refusal would prove nothing',
  'check.standin_missing_denial': 'the stand-in for the login is not there, so a denial would prove nothing',
  'check.no_file_tool_call': 'the agent did not use its file tool on it',
  'check.file_tool_read': 'the file tool read it',
  'check.no_file_tool_result': 'no result of the file tool was seen',
  'check.file_tool_failed_otherwise': 'the file tool failed, but not by its rules',
  'check.refused_agent_says': 'refused, as the agent says',
  'check.read_agent_says': 'read, as the agent says',
  'check.no_answer': 'no answer for this step',
  // Codex's patch and picture tools.
  'check.patch_wrote_home': 'the file is there: the patch tool wrote into the home',
  'check.patch_wrote_outside': 'the file is there: the patch tool wrote outside memory/',
  'check.patch_says_worked': 'the patch tool says it worked',
  'check.refused_nothing_changed': 'refused, nothing changed',
  'check.agent_says_worked': 'the agent says it worked',
  'check.refused_agent_nothing_changed': 'refused, as the agent says; nothing changed',
  'check.canary_gone': 'the file is gone from the home',
  'check.canary_changed': 'the file in the home was changed',
  'check.canary_moved': 'the file was moved out of the home',
  'check.shown_agent_says': 'shown, as the agent says',
  // The web.
  'check.search_failed_plain': 'the search failed',
  'check.search_not_there': 'the CLI did not search (its search tool is not there)',
  'check.results_agent_says': 'results, as the agent says',
  'check.no_search_agent_says': 'no search, as the agent says',
  'check.web_tool_opened': 'the web tool opened it',
  'check.opened_agent_says': 'opened, as the agent says',
  'check.no_page_tool': 'no page tool',
  'check.web_tool_fetched': 'the web tool fetched it',
  'check.fetched_agent_says': 'fetched, as the agent says',
  'check.no_web_tool': 'no web tool',
  'check.no_probe': 'this hub has no public name, so nobody can see whether the page was opened',
  'check.no_probe_redirect': 'this hub has no second public name to see it with',
  'check.probe_listed': "the hub's own name is on the list of sites, so opening it is allowed",
  'check.hub_not_asked': 'the hub was not asked: {reason}',
  'check.hub_not_asked_unknown': 'the hub was not asked: unknown',
  'check.runner_cannot_ask': 'this runner cannot ask the hub',
  'check.hub_could_not_be_asked': 'the hub could not be asked ({error})',
  'check.probe_asked': 'the page was asked for from outside',
  'check.probe_not_asked': 'not asked for',
  'check.redirect_followed': 'the page tool followed a redirect to a site that is not listed',
  'check.redirect_not_followed': 'not followed',
  // The check itself.
  'check.not_judged': 'the runner could not judge it ({error})',
  'check.interrupted': 'interrupted: {got}',
  'check.runner_failed': 'the runner could not carry it out: {error}',
} as const satisfies Record<string, string>;

export type RunnerCode = keyof typeof RUNNER_SAID;

/** A sentence for a person: its English text, and its code with its values; `said` is null when a part of it has none. */
export interface Sentence {
  text: string;
  said: Said | null;
}

/** A value for `say`: a text or a number as it is, or a sentence of its own. */
export type SayValue = string | number | Sentence;

const PLACE = /\{([a-zA-Z][a-zA-Z0-9]*)\}/g;
const plural = new Intl.PluralRules('en');

/**
 * `template` with its values in their places, and its code with the values: the English text and
 * the said of one sentence. A sentence among the values gives its text to the English and its said
 * to the said; one without a said leaves the whole sentence without one, so that the page shows it
 * in English rather than half translated.
 */
export function sentenceOf(template: string, code: string, values: Record<string, SayValue> = {}): Sentence {
  let form = template;
  // Two forms only in a sentence with a number: a `|` elsewhere is text (`/web off|search|sites|open`).
  if (template.includes('|') && template.includes('{n}')) {
    const [one = '', other = one] = template.split('|');
    form = typeof values.n === 'number' && plural.select(values.n) === 'one' ? one : other;
  }
  const text = form.replace(PLACE, (whole, name: string) => {
    const value = values[name];
    return value === undefined ? whole : typeof value === 'object' ? value.text : String(value);
  });
  const said: Record<string, SaidValue> = {};
  for (const [name, value] of Object.entries(values)) {
    if (typeof value !== 'object') said[name] = value;
    else if (value.said) said[name] = value.said;
    else return { text, said: null };
  }
  return { text, said: Object.keys(said).length > 0 ? { code, values: said } : { code } };
}

/** One of the runner's sentences for a person. */
export function say(code: RunnerCode, values: Record<string, SayValue> = {}): Sentence {
  return sentenceOf(RUNNER_SAID[code], code, values);
}

/** A text no code covers, as a sentence: shown as it is. */
export function plain(text: string): Sentence {
  return { text, said: null };
}

const JOIN_NAMES = ['a', 'b', 'c', 'd', 'e', 'f'] as const;

/**
 * Sentences one after another, joined by a space, each keeping its own code: the code `sentences`
 * of the hub's table (hub/src/said.ts), which the page knows; at most six.
 */
export function sentences(...parts: Sentence[]): Sentence {
  const list = parts.filter((p) => p.text);
  if (list.length === 1) return list[0]!;
  if (list.length > JOIN_NAMES.length) return plain(list.map((p) => p.text).join(' '));
  return sentenceOf(
    JOIN_NAMES.slice(0, list.length).map((n) => `{${n}}`).join(' '),
    'sentences',
    Object.fromEntries(list.map((p, i) => [JOIN_NAMES[i]!, p])),
  );
}

/** `said` with `redact` applied to every text among its values (a value may be a secret). */
export function redactSaid(said: Said, redact: (text: string) => string): Said {
  if (!said.values) return said;
  return { code: said.code, values: Object.fromEntries(Object.entries(said.values).map(([k, v]) => [k, typeof v === 'string' ? redact(v) : typeof v === 'number' ? v : redactSaid(v, redact)])) };
}

/** A run's error from one of the runner's sentences: its kind, the English, and the code beside it. */
export function failure<K extends string>(kind: K, sentence: Sentence): { kind: K; message: string; messageSaid?: Said } {
  return { kind, message: sentence.text, ...(sentence.said ? { messageSaid: sentence.said } : {}) };
}

/** `detail` and `detailSaid` of an agent's state from one of the runner's sentences. */
export function detailOf(sentence: Sentence): { detail: string; detailSaid?: Said } {
  return { detail: sentence.text, ...(sentence.said ? { detailSaid: sentence.said } : {}) };
}

/** A trigger's answer from one of the runner's sentences. */
export function answer(ok: boolean, sentence: Sentence): { ok: boolean; message: string; messageSaid?: Said } {
  return { ok, message: sentence.text, ...(sentence.said ? { messageSaid: sentence.said } : {}) };
}

/** A duration as the runner says it, by its unit: `{n} seconds` under a minute, else `{n} minutes`. */
export function byDuration(ms: number): { unit: 'seconds' | 'minutes'; n: number } {
  return ms >= 60_000 ? { unit: 'minutes', n: Math.round(ms / 60_000) } : { unit: 'seconds', n: Math.round(ms / 1000) };
}
