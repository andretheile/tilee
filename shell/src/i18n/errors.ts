// The page's own sentence for an error code of the hub. The hub's
// `message` is for developers and agents and stays English; the page shows it only for a code that
// is not here. A place that knows better words for a code (signing in, a secret, a share) keeps its
// own and falls back to these through errorSentence (error-sentence.ts).
//
// Where the hub's message for a code is one fixed sentence for people, the English here is that
// sentence with its first letter capitalised and a full stop at the end. Where it names values (a
// handle, a limit, a widget), the page says it without them.

import {
  MAX_SECRETS,
  SCRIPT_CODE_MAX,
  SCRIPT_TITLE_MAX,
  ASK_ANSWERS_MAX,
  ASK_ANSWERS_MIN,
  ASK_DAYS_MAX,
  ASK_OPEN_MAX,
  ASK_PEOPLE_MAX,
  ASK_TEXT_MAX,
  ASKS_PER_DAY,
  ASKS_PER_DAY_TO_ONE,
  DISPLAY_NAME_MAX,
  NOTE_MAX,
  SECRET_NAME_PATTERN,
  SECRET_RESERVED_NAMES,
  SECRET_RESERVED_PREFIXES,
  WISH_MAX,
} from '../shared/index.ts';
import { formatNumber, t } from './index.ts';
import { MODEL_TITLE_MAX } from '../words/model-names.ts';
import { settingsPlace } from '../words/settings-place.ts';

/**
 * For a person whose builder an administrator switched off: the chat's and the empty board's one
 * sentence, and the refusal `builder_off`.
 */
export function noBuilderSentence(): string {
  return t('An administrator has switched off the builder for your account. You’ll find ready-made tiles in the gallery.');
}

/** A sentence for each code, in the page's language when it is called. */
export const ERROR_SENTENCES: Partial<Record<string, () => string>> = {
  // Signing in, invitations, links.
  bad_credentials: () => t('The handle or the password is wrong.'),
  busy: () => t('The server is busy. Try again in a moment.'),
  too_many_attempts: () => t('Too many sign-in attempts. Try again in 15 minutes.'),
  not_signed_in: () => t('Sign in first.'),
  invalid_invite: () => t('This invitation is no longer valid.'),
  handle_mismatch: () => t('This invitation is for another handle.'),
  handle_taken: () => t('That handle is taken. Try another one.'),
  invalid_handle: () => t('Use 1 to 40 lowercase letters, digits, “_” and “-”. Start with a letter or a digit.'),
  reserved_handle: () => t('This handle is reserved. Choose another one.'),
  registration_closed: () => t('Invitations are switched off. Nobody can create an account right now.'),
  no_places_left: () => t('This server has no room for another AI.'),
  accounts_full: () => t('This server has no free accounts right now.'),
  needs_workspace: () => t('You need an AI of your own for this tile. Set it up in {place}.', { place: settingsPlace('workspace') }),
  // A board that lives on the hub.
  entry_refused: () => t('This tile can’t be added.'),
  workspace_board: () => t('Only the builder deletes these files. Take the tile off the board instead.'),
  history_unreadable: () => t('This version can no longer be read.'),
  managed_unavailable: () => t('Here your AI only runs on your own computer.'),
  already_has_workspace: () => t('A computer is already connected to this account.'),
  password_required: () => t('Enter your password to continue.'),
  // A workspace of one's own and its token, and signing up.
  acting_for_another: () => t('Your computer belongs to your own account. Switch to it first.'),
  managed_workspace: () => t('Your AI runs on this server. You don’t need a key.'),
  not_offered: () => t('This server sets this up by itself. You don’t have to do anything.'),
  too_many_tokens: () => t('Enough keys were created today. Try again tomorrow.'),
  too_many_signups: () => t('This server takes no more new accounts today. Try again tomorrow.'),
  board_damaged: () => t('Some files of this board are damaged. Go back to an earlier version in the history, or remove the affected tiles.'),
  workspace_uploads_full: () => t('Your space on the server is full. Delete a site, a tile or a file.'),
  board_full: () => t('This board’s space is full. Remove a tile.'),
  account_suspended: () => t('The person who runs this server has suspended this account.'),
  invalid_reset: () => t('This link is no longer valid.'),
  invalid_language: () => t('This language isn’t available here.'),
  invalid_timezone: () => t('Choose a time zone from the list.'),
  // Passkeys; entry/passkeys.ts has its own words for the rest of their codes.
  bad_passkey: () => t('That passkey didn’t work. Try again or use your password.'),
  passkeys_off: () => t('This server isn’t offering passkeys right now. Use your password.'),
  too_many_passkeys: () => t('You can have up to 10 passkeys. Remove one to add another.'),
  // Sign-in through another service; entry/signing-in/providers.tsx has its own words where a place knows better.
  oidc_off: () => t('This server has no sign-in with other services.'),
  unknown_provider: () => t('This server has no sign-in with this service.'),
  oidc_unreachable: () => t('The other service isn’t answering right now. Try again later.'),
  confirmation_required: () => t('To confirm, sign in to your service once more.'),
  has_password: () => t('Enter your password instead.'),
  no_sign_in: () => t('Your account has no sign-in with this service.'),
  identity_exists: () => t('There’s already a sign-in with this service. Remove it first.'),
  last_sign_in: () => t('This is your last sign-in. Add another one first.'),
  no_identity: () => t('The sign-in with the other service has expired. Start again.'),
  identity_expired: () => t('The sign-in with the other service has expired. Start again.'),
  identity_taken: () => t('This sign-in already belongs to another account.'),
  identity_mismatch: () => t('This sign-in belongs to another invitation. Start again.'),
  // Asking the people who have a tile.
  may_not_ask: () => t('Only people who can change the tile can ask.'),
  ask_text: () => t('A question can have up to {max} characters.', { max: ASK_TEXT_MAX }),
  ask_answers: () => t('A question needs {min} to {max} different answers.', { min: ASK_ANSWERS_MIN, max: ASK_ANSWERS_MAX }),
  ask_link: () => t('Web and e-mail addresses, @names and /commands aren’t allowed here.'),
  ask_until: () => t('Choose a time within the next {n} days.', { n: ASK_DAYS_MAX }),
  ask_need: () => t('You aren’t asking that many people.'),
  nobody_asked: () => t('Choose who you want to ask.'),
  too_many_asked: () => t('You can ask up to {max} people at once.', { max: ASK_PEOPLE_MAX }),
  cannot_ask: () => t('One of them can’t be asked any more. Open this window again.'),
  asked_enough: () => t('You’ve asked one of them {n} times today. Leave them out or ask tomorrow.', { n: ASKS_PER_DAY_TO_ONE }),
  too_many_open: () => t('You can’t have more than {n} open questions. Close one first.', { n: ASK_OPEN_MAX }),
  too_many_asks: () => t('You’ve asked {n} questions today. Ask again tomorrow.', { n: ASKS_PER_DAY }),
  ask_change: () => t('The tile can’t take this.'),
  ask_place: () => t('That place in the tile is gone or already filled.'),
  ask_ended: () => t('This question is already decided.'),
  nobody_left: () => t('There’s nobody left to ask again.'),
  // Wishing for a change of somebody else's tile, and what its owner makes of it.
  wish_text: () => t('At most {max} characters.', { max: WISH_MAX }),
  wish_link: () => t('Web and e-mail addresses, @names and /commands aren’t allowed in a request.'),
  wish_own_tile: () => t('This is your own tile. Tell your builder.'),
  cannot_wish: () => t('This person doesn’t take requests from you.'),
  wish_too_many: () => t('You can’t have more open requests for this tile. Withdraw one first.'),
  wished_enough: () => t('That’s enough for this person today. Ask again tomorrow.'),
  wish_taken: () => t('The builder already has this request.'),
  wish_in: () => t('This request is already done.'),
  still_building: () => t('The builder is still working. Try again after that.'),
  tile_changed: () => t('The tile has just changed. Read it again.'),
  not_withheld: () => t('Everyone already has this version.'),
  no_way_back: () => t('The others’ version is unknown. Choose it in the tile’s history.'),
  // Administrators, page accounts, the first visit.
  not_admin: () => t('Only administrators can do this.'),
  invitation_ended: () => t('This invitation is no longer valid.'),
  unknown_invitation: () => t('This invitation doesn’t exist.'),
  unknown_account: () => t('This account doesn’t exist.'),
  invalid_note: () => t('This note isn’t allowed.'),
  not_failed: () => t('There’s no failed attempt to repeat here.'),
  no_provisioner: () => t('This server doesn’t create workspaces. Use scripts/add-workspace on the server.'),
  not_a_person: () => t('A page account can’t create another one.'),
  too_many_page_accounts: () => t('You can’t manage more page accounts.'),
  last_manager: () => t('A page account needs a manager. Add another one first.'),
  // Deleting an account retires its handle for 12 months: at most 5 page accounts a day, so that making
  // and deleting them cannot retire handles in a loop.
  page_accounts_today: () => t('You can’t create more than 5 page accounts a day.'),
  // Only a page account's owner removes another manager or deletes it.
  not_owner: () => t('Only the owner can remove managers or delete this page account.'),
  workspace_still_listed: () => t('The workspace is still on its machine. You can mark it as removed when it’s gone from there.'),
  unknown_page_account: () => t('You don’t manage a page account with this handle.'),
  unknown_user: () => t('Nobody here has that handle. Ask them for it. It starts with @.'),
  other_server: () => t('This address belongs to another server. Only people from this one work here.'),
  // Tiles between servers.
  no_address: () => t('For other servers, enter the full address, such as {example}.', { example: '@mira@tilee.example' }),
  stays_here: () => t('Only tiles with a page of their own can be shared with other servers.'),
  own_build_changed: () => t('This server runs a modified Tilee. It can’t share with other servers.'),
  server_unknown: () => t('There’s no Tilee at this address that can share. Check the address.'),
  server_doubted: () => t('The other server has a new key. An administrator has to check it first.'),
  server_changed: () => t('The other server runs a modified Tilee. You can’t share with it.'),
  server_blocked: () => t('Your administrator doesn’t allow sharing with this server.'),
  already_shared: () => t('This tile is already shared with this person.'),
  too_many_far: () => t('This tile can’t be shared with more people on other servers.'),
  confirm_late: () => t('That took too long. Nothing was shared.'),
  confirm_changed: () => t('Something has changed since. Nothing was shared, so take another look.'),
  onboarding_done: () => t('The first visit is over.'),
  // Publishing.
  source_exists: () => t('There’s already a source with this name.'),
  too_many_sources: () => t('You can’t have more sources. End one first.'),
  invalid_end: () => t('The last day can’t be in the past.'),
  unknown_source: () => t('This source has already ended.'),
  // Mail and codes, registering with an address, a forgotten password.
  codes_off: () => t('This server doesn’t send emails, so there’s no code.'),
  invalid_address: () => t('That doesn’t look like an email address. Is there a typo?'),
  too_many_codes: () => t('We’ve already sent several codes to this address. Use the newest one, or try again in an hour.'),
  too_many_mails: () => t('Too many people are asking for a code right now. Try again in an hour.'),
  mail_unavailable: () => t('We can’t send emails right now. Try again in a few minutes.'),
  no_challenge: () => t('This page has expired. Enter your email address again to get a new code.'),
  code_expired: () => t('That code has expired. Ask for a new one.'),
  already_verified: () => t('That code has already been used.'),
  wrong_code: () => t('That code isn’t right.'),
  too_soon: () => t('Wait a moment before you ask for another code.'),
  too_many_checks: () => t('Too many handles checked. Wait a minute.'),
  address_required: () => t('This invitation asks for your e-mail address first. Load the page again.'),
  address_taken: () => t('This address already has an account. Sign in instead.'),
  same_address: () => t('This is already your address.'),
  invalid_password: () => t('Your password needs at least {n} characters.', { n: 10 }),
  no_privacy: () => t('This server has no privacy notice.'),
  no_imprint: () => t('This server has no imprint.'),
  // An account is made only with the terms' acceptance, where the server has terms.
  no_terms: () => t('This server has no terms of use.'),
  terms_required: () => t('Accept the terms of use to create your board.'),
  // The hub has another text of the terms than the one the page showed.
  terms_changed: () => t('The terms of use have just changed. Read them again.'),
  not_from_workspace: () => t('This only works through the board’s address.'),
  // Agents, sign-ins, checks.
  invalid_agent: () => t('This AI isn’t available here.'),
  unknown_agent: () => t('This AI isn’t available here.'),
  not_installed: () => t('This AI isn’t available here.'),
  unknown_program: () => t('This AI isn’t available here.'),
  comes_again: () => t('This server was updated, and its program is being installed again. Try again in a moment.'),
  notes_working: () => t('Your assistant is answering right now. Try again after that.'),
  notes_changed: () => t('This has just changed. You see the new version.'),
  notes_gone: () => t('This is no longer in the notes.'),
  notes_invalid: () => t('This can’t be noted like this.'),
  notes_full: () => t('That’s too much for the notes. Shorten it or delete something.'),
  notes_kept: () => t('Some of it couldn’t be deleted here. Ask your assistant to do it.'),
  notes_unavailable: () => t('The notes can’t be read right now. Try again in a moment.'),
  note_too_long: () => t('This note is too long to show. Shorten it first.'),
  own_notes: () => t('These are your own notes. Show them to others.'),
  not_wanted: () => t('This person doesn’t want notes from you.'),
  too_many_readers: () => t('You can’t show notes to more than {n} people.', { n: 30 }),
  too_many_shown: () => t('You can’t show one person more than {n} notes.', { n: 200 }),
  people_only: () => t('A page account can’t show notes.'),
  no_notes: () => t('This board has no assistant.'),
  too_many_wishes: () => t('No more assistants can have words of their own. Empty another one’s first.'),
  workspace_offline: () => t('Your AI is offline. Try again when it’s back.'),
  workspace_starting: () => t('Your AI is starting. Try again in a moment.'),
  workspace_not_protected: () => t('This server needs an update first. Ask your administrator.'),
  not_protected: () => t('This server needs an update first. Ask your administrator.'),
  login_in_progress: () => t('A sign-in is already running. Finish or cancel it.'),
  login_ended: () => t('This sign-in has ended.'),
  unknown_login: () => t('This sign-in has expired. Start again.'),
  too_many_logins: () => t('Too many sign-in attempts. Wait 10 minutes, then try again.'),
  not_waiting_for_code: () => t('No code is needed right now.'),
  code_too_large: () => t('That’s too long. Paste only the code.'),
  link_host_not_allowed: () => t('The link doesn’t lead to the provider. The sign-in was ended.'),
  agent_unavailable: () => t('Your AI is paused or signed out.'),
  no_active_agent: () => t('Connect an AI for the chat first.'),
  agent_took_over: () => t('Choose an AI for routines in {place} first.', { place: settingsPlace('agents') }),
  check_in_progress: () => t('A check is running. Wait until it’s done.'),
  check_ended: () => t('This check is over.'),
  no_check: () => t('This AI hasn’t been checked yet.'),
  unknown_check: () => t('This check doesn’t exist.'),
  nobody_signs_in: () => t('The person who runs the server decides who may use this AI.'),
  model_not_yours: () => t('This AI model is no longer available to you. Choose another one.'),
  model_spent: () => t('Your budget for this AI model is used up for this month. Choose another one.'),
  no_model: () => t('This server has no AI of its own.'),
  model_away: () => t('The AI can’t be reached right now. Try again in a few minutes.'),
  model_computer_off: () => t('The computer with the AI is off or asleep. Try again later.'),
  model_broke_off: () => t('The AI stopped. Try again.'),
  model_refused: () => t('The AI didn’t accept this. It may be too long.'),
  model_misconfigured: () => t('The AI isn’t answering properly. The server’s log says why.'),
  too_many_at_once: () => t('The AI is still answering other questions of yours. Try again after that.'),
  // The models of the server, for administrators.
  invalid_key: () => t('OpenRouter doesn’t accept this key. Copy it again from openrouter.ai under Keys.'),
  key_missing: () => t('A paid model needs a key from OpenRouter.'),
  provider_away: () => t('OpenRouter isn’t answering. Try again in a few minutes.'),
  unknown_model: () => t('OpenRouter no longer has this model.'),
  invalid_limit: () => t('Whole dollars, from {least} to {most}.', { least: 1, most: 1000 }),
  invalid_model_title: () => t('The name can have at most {n} characters.', { n: MODEL_TITLE_MAX }),
  model_title_taken: () => t('Another model already has this name.'),
  model_set_up: () => t('This model was set up on the server itself (MODEL_URL). You can only remove it there.'),
  // The plain chat.
  unknown_talk: () => t('This conversation no longer exists.'),
  talk_full: () => t('This conversation is full. Continue in a new one.'),
  too_many_talks: () => t('You can’t have more conversations. Delete an old one first.'),
  talk_underway: () => t('An answer is being written here. Wait, or stop it.'),
  nothing_to_check: () => t('There’s nothing to check for this AI here.'),
  run_in_progress: () => t('Your AI is working right now. Check it after that.'),
  // The chat and its files.
  empty_message: () => t('Write something first.'),
  message_too_long: () => t('This message is too long.'),
  queue_full: () => t('Other messages are still waiting. Send this one later.'),
  run_ended: () => t('This run is over.'),
  unknown_run: () => t('This run doesn’t exist.'),
  command_with_attachments: () => t('Commands can’t have files. Send the files separately.'),
  too_many_attachments: () => t('This message has too many files.'),
  too_large: () => t('This file is too large.'),
  uploads_full: () => t('Too many files are waiting already. Remove some.'),
  upload_incomplete: () => t('The file didn’t arrive completely. Attach it again.'),
  unknown_upload: () => t('A file is no longer there. Attach it again.'),
  no_file_space: () => t('You can’t attach files until this server is updated. Ask your administrator.'),
  over_allowance: () => t('Your space is full. Delete something first.'),
  // Routines.
  too_many_routines: () => t('You can’t have more routines.'),
  unknown_routine: () => t('This routine doesn’t exist.'),
  routine_running: () => t('A routine is still running. Wait until it’s done.'),
  daily_limit: () => t('All of today’s runs are used up.'),
  not_approved: () => t('Allow this routine first.'),
  approval_needs_user: () => t('Only you can allow this routine.'),
  writes_need_user: () => t('Only you can let a routine write to a shared tile.'),
  widget_has_routine: () => t('This tile already has a routine.'),
  // What must fit.
  unknown_rule: () => t('This rule no longer exists.'),
  too_many_rules: () => t('You can’t have more rules. Delete one first.'),
  rule_watched: () => t('This rule already exists.'),
  rule_unchecked: () => t('This rule can’t be checked with your tiles.'),
  // Widgets, their data, the board.
  unknown_widget: () => t('This tile doesn’t exist.'),
  read_only: () => t('You can only view this.'),
  // A line of Today that was finished there.
  line_changed: () => t('This has changed. Open the tile.'),
  // A file for a tile that reads its kind by itself.
  no_reader: () => t('The tile can no longer read such files.'),
  intake_busy: () => t('Other files are still being read. Try again in a moment.'),
  // A change of a tile that the assistant proposed.
  not_kept: () => t('This is no longer saved.'),
  line_not_kept: () => t('You can’t undo this here any more. Open the tile.'),
  tile_busy: () => t('Others are changing this tile right now. Try again in a moment.'),
  owner_full: () => t('This tile’s space is full. Its owner has to delete something.'),
  forbidden: () => t('You can’t change this data any more.'),
  storage_full: () => t('The space for your tiles is full. Delete something first.'),
  no_refresh_script: () => t('This tile has no refresh script.'),
  refresh_timeout: () => t('No answer. Try again.'),
  unknown_commit: () => t('This version isn’t in the history.'),
  not_in_now: () => t('This tile isn’t in Today.'),
  no_connect_script: () => t('This tile has no connect script now. Ask the builder to add one.'),
  connect_in_progress: () => t('A connection is already running. Finish or cancel it.'),
  connect_ended: () => t('This connection has expired. Start again.'),
  unknown_connect: () => t('This connection has expired. Start again.'),
  too_many_connects: () => t('Too many attempts. Wait 10 minutes, then try again.'),
  link_not_allowed: () => t('The site’s link isn’t secure. The connection was ended.'),
  image_too_large: () => t('The picture is too large.'),
  invalid_image: () => t('This picture doesn’t work.'),
  invalid_theme: () => t('This look doesn’t work.'),
  // Sharing, lists, pages.
  unknown_list: () => t('This list doesn’t exist.'),
  list_full: () => t('This list can’t have more people.'),
  list_name_taken: () => t('You already have a list with this name.'),
  too_many_tile_chats: () => t('You can’t have more tile chats. Remove one first.'),
  too_many_lists: () => t('You can’t have more lists.'),
  own_list: () => t('That’s you. Add other people.'),
  own_tile: () => t('This is your own tile. Share it with others.'),
  too_many_persons: () => t('You can share with at most 50 people individually. Use a list instead.'),
  too_many_handles: () => t('Too many wrong handles. Try again in an hour.'),
  not_published: () => t('The builder is still working on this tile. You can share it when it is finished.'),
  pages_off: () => t('This server has no pages.'),
  memory_there: () => t('You already have this tile. It may be waiting under +.'),
  // A script of the person's own.
  script_title: () => t('The name needs 1 to {max} characters.', { max: SCRIPT_TITLE_MAX }),
  script_language: () => t('This page is out of date. Copy your text and reload it.'),
  script_code: () => t('Write the script first.'),
  script_code_long: () => t('The script is too long. At most {max} characters.', { max: formatNumber(SCRIPT_CODE_MAX) }),
  script_every: () => t('This page is out of date. Copy your text and reload it.'),
  script_secrets: () => t('At most {max} keys per script.', { max: MAX_SECRETS }),
  runner_before_scripts: () => t('Your own scripts need an update. If your AI runs on your computer, update it there.'),
  owner_only: () => t('This tile can’t be shared.'),
  site_page_only: () => t('You can only show a site on your page.'),
  invalid_host: () => t('Enter a host name, such as example.org or example.org:8443.'),
  no_data: () => t('This tile has no data of its own, so it has no push address.'),
  too_many_pushes: () => t('Too many pushes. Try again in a minute.'),
  too_many_streams: () => t('This page is open too often. Try again later.'),
  too_many_requests: () => t('Too many requests. Try again in a minute.'),
  speech_away: () => t('I can’t hear you right now. Try again in a moment, or type.'),
  // Jobs.
  unknown_job: () => t('This job doesn’t exist.'),
  job_running: () => t('Only one job can run at a time, and another one is running.'),
  job_ended: () => t('This job has already ended.'),
  job_changed: () => t('This job has just changed. Look at it again.'),
  not_running: () => t('This job isn’t running.'),
  invalid_input: () => t('The job doesn’t accept this answer. Pick another one, then start it.'),
  answered: () => t('This request was already answered.'),
  builder_off: noBuilderSentence,
  request_expired: () => t('This request expired after 24 hours. Ask the builder again.'),
  unknown_request: () => t('This request doesn’t exist.'),
  // The library and the gallery.
  not_prepared: () => t('Have the builder make the copy first.'),
  consent_outdated: () => t('The consent text has changed. Read it again.'),
  changed: () => t('This has just changed. Take another look.'),
  // Looks of the gallery and one's own.
  unknown_look: () => t('This look no longer exists.'),
  too_many_looks: () => t('You can’t have more looks of your own. Remove one in the settings under “Look” first.'),
  look_changed: () => t('You changed this look, so it wasn’t replaced.'),
  look_taken: () => t('You haven’t changed anything in this look yet. Change its colours, corners or font, then you can share it as yours.'),
  look_has_css: () => t('This look uses CSS. That only works on your own board, so you can’t share it.'),
  look_known: () => t('The gallery already has exactly this look.'),
  // A tile's instructions for the assistant.
  no_playbook: () => t('This tile has no instructions for the assistant.'),
  playbook_broken: () => t('These instructions aren’t written correctly, so you can’t switch them on. Ask your builder to rewrite them.'),
  playbook_busy: () => t('This is already being switched.'),
  playbook_hidden: () => t('An administrator has hidden their tile. The instructions stay off.'),
  playbook_not_seen: () => t('First decide whether your assistant follows this tile’s instructions.'),
  not_offerable: () => t('The builder has to change the copy first.'),
  entry_removed: () => t('An administrator removed this entry. Withdraw it, then you can offer again.'),
  too_many_entries: () => t('You can’t have more entries in the gallery. Withdraw one first.'),
  too_many_offers: () => t('Too many offers in one hour. Try again later.'),
  unknown_entry: () => t('This is no longer in the gallery.'),
  script_not_seen: () => t('This tile contains someone else’s script. Look at it first.'),
  take_pending: () => t('A tile is already being added. Try again after that.'),
  // A tile that knows its people is switched on only once the hub knows where its page came from.
  people_wait: () => t('This tile was only just added. Try again in a moment.'),
  invalid_query: () => t('Enter 1 to 500 characters.'),
  rate_limited: () => t('That was a lot of searches. Try again in a minute.'),
  // What the page sent was not as the hub expects: a fault of the page, or of an old one.
  invalid_body: () => t('That didn’t work. Check what you entered.'),
  invalid_json: () => t('That didn’t work. Reload the page.'),
  invalid_layout: () => t('That didn’t work. Reload the page.'),
  invalid_view: () => t('That didn’t work. Reload the page.'),
  invalid_conversation: () => t('That didn’t work. Reload the page.'),
  invalid_preview: () => t('That didn’t work. Reload the page.'),
  invalid_widget_name: () => t('That didn’t work. Reload the page.'),
  invalid_base: () => t('That didn’t work. Reload the page.'),
  unknown_snapshot: () => t('That didn’t work. Reload the page.'),
  method_not_allowed: () => t('That didn’t work. Reload the page.'),
  invalid_name: () => t('This name isn’t allowed.'),
  payload_too_large: () => t('That is too large to send.'),
  forbidden_origin: () => t('The server refused this. Reload the page.'),
  not_found: () => t('This no longer exists.'),
  internal_error: () => t('Something went wrong on the server. Try again in a moment.'),
  // Connectors and the tiles that run there.
  connector_not_for_page_account: () => t('A connector belongs to your own account. Switch back first.'),
  too_many_connector_tokens: () => t('Enough keys were created today. Try again tomorrow.'),
  invalid_home_address: () => t('Enter an address in your home network, such as 192.168.1.20 or 192.168.1.0/24.'),
  hub_board: () => t('A connector needs an AI of your own. Your board has none.'),
  connector_limit: () => t('You can’t have more than one connector. Remove it first.'),
  name_taken: () => t('You already have a connector with this name.'),
  unknown_connector: () => t('This connector no longer exists.'),
  unknown_tile: () => t('This tile no longer runs at this connector.'),
  connector_refused: () => t('This tile can’t run at a connector like this. Ask the builder.'),
  no_files: () => t('This tile’s files are still on their way. Try again in a moment.'),
  digest_changed: () => t('The files have just changed. Look at them again.'),
  invalid_reaches: () => t('Enter an address for each place.'),
  connector_offline: () => t('Your connector isn’t connected. Start it first.'),
  connector_missing: () => t('This tile needs a connector. Create one in {place}.', { place: settingsPlace('connectors') }),
  connector_waits: () => t('Allow this tile’s files first.'),
  connector_not_published: () => t('This tile isn’t finished yet.'),
  not_this_connector: () => t('This connector doesn’t run this tile.'),
  // Apps with access (Authorize.tsx): why an app's request cannot be asked about or allowed.
  page_account: () => t('Apps only get access to your own account. Switch to it first.'),
  too_many_apps: () => t('You can’t have more apps. Remove one in {place} first.', { place: settingsPlace('apps') }),
  unknown_app: () => t('This app is unknown here.'),
  app_unreadable: () => t('The app isn’t answering properly. Try again later.'),
  return_address: () => t('This app uses an address that isn’t allowed, so it gets no access.'),
  // Downloading one's tiles: the limit is the person's, over all their accounts, and a download the workspace did not answer counts.
  too_many_exports: () => t('You can’t download more than 6 times an hour. Try again later.'),
  export_too_large: () => t('Your board is too large for a download (at most 1 GB).'),
};

/**
 * The hub's reasons for refusing a display name or a note (shell/src/shared/names.ts), which come as
 * `invalid_body`, `invalid_name` or `invalid_note`: each has the page's own sentence.
 */
const REASONS: Record<string, () => string> = {
  'the name must not be empty': () => t('The name can’t be empty.'),
  'the name may not contain "@": that is how handles are written': () => t('The name can’t contain “@”.'),
  'the name may not contain brackets': () => t('The name can’t contain brackets.'),
  'the name may not contain control characters, invisible characters or direction marks': () =>
    t('The name contains invisible characters.'),
  // i18n-ignore
  [`the name may have at most ${DISPLAY_NAME_MAX} characters`]: () => t('The name can have at most {n} characters.', { n: DISPLAY_NAME_MAX }),
  'the note may not contain control characters, invisible characters or direction marks': () =>
    t('The note contains invisible characters.'),
  // i18n-ignore
  [`the note may have at most ${NOTE_MAX} characters`]: () => t('The note can have at most {n} characters.', { n: NOTE_MAX }),
};

/** The page's sentence for an error of the hub, if it has one: by the reason it names, else by its code. */
export function errorText(code: string, message: string): string | null {
  const reason = REASONS[message.replace(/^[a-z_.]+: /, '')];
  if (reason) return reason();
  return Object.hasOwn(ERROR_SENTENCES, code) ? (ERROR_SENTENCES[code]?.() ?? null) : null;
}

/** Why `name` cannot be a secret's name, in the page's words (the hub's secretNameProblem); null when it can. */
export function secretNameText(name: string): string | null {
  if (!SECRET_NAME_PATTERN.test(name)) return t('Use 2 to 64 capital letters, digits and underscores, such as WEATHER_API_KEY. Start with a letter.');
  const prefix = SECRET_RESERVED_PREFIXES.find((p) => name.startsWith(p));
  if (prefix) return t('The name can’t start with {prefix}.', { prefix });
  if (SECRET_RESERVED_NAMES.includes(name)) return t('{name} isn’t allowed as a name.', { name });
  return null;
}
