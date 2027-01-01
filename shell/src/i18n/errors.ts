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
  return t('An admin of this server has switched the builder off for your account. The assistant reads and changes your data and Today, and the gallery has tiles to take.');
}

/** A sentence for each code, in the page's language when it is called. */
export const ERROR_SENTENCES: Partial<Record<string, () => string>> = {
  // Signing in, invitations, links.
  bad_credentials: () => t('The handle or the password is wrong.'),
  busy: () => t('Other passwords are being checked right now; try again in a moment.'),
  too_many_attempts: () => t('Too many sign-in attempts. Try again in 15 minutes.'),
  not_signed_in: () => t('Sign in first.'),
  invalid_invite: () => t('This invite is not valid: it may have been used, withdrawn or have expired.'),
  handle_mismatch: () => t('This invite is for another handle.'),
  handle_taken: () => t('That handle is taken. Pick another one.'),
  invalid_handle: () => t('That is not a valid handle: use 1 to 40 lowercase letters, digits, “_” and “-”, starting with a letter or digit.'),
  reserved_handle: () => t('That handle is reserved. Pick another one.'),
  registration_closed: () => t('Invitations are switched off on this server: no new account can be made now.'),
  no_places_left: () => t('This server has no place left for another AI.'),
  accounts_full: () => t('This server has reached its maximum number of accounts right now.'),
  needs_workspace: () => t('This tile includes a script and needs an AI of your own, which {place} sets up.', { place: settingsPlace('workspace') }),
  // A board that lives on the hub.
  entry_refused: () => t('This tile holds something no board can take from the library, so it cannot be taken.'),
  workspace_board: () => t("The files of this tile are deleted by the builder. Take the tile off the board instead."),
  history_unreadable: () => t('That state of the board cannot be read any more.'),
  managed_unavailable: () => t('On this server you can run your AI only on your own computer.'),
  already_has_workspace: () => t('A computer is already connected to this account.'),
  password_required: () => t('Enter your current password to continue.'),
  // A workspace of one's own and its token, and signing up.
  acting_for_another: () => t('Your own computer is for your own account only: stop acting for the page account first.'),
  managed_workspace: () => t('Your AI runs on this server, so there is no key to create here.'),
  not_offered: () => t('This server sets this up itself: there is nothing to do here.'),
  too_many_tokens: () => t('Enough keys were created for this account today. Try again tomorrow.'),
  too_many_signups: () => t('As many people signed up today as this server takes in a day. Try again tomorrow.'),
  board_damaged: () => t("Files of this board were damaged on the server and could not be brought back, so the change was not saved. Go back to an earlier state of the board in History, or remove the damaged tiles."),
  workspace_uploads_full: () => t('Your board keeps as much on the server as it may. Make a site or the board smaller, remove a site, or delete a file.'),
  board_full: () => t('This board keeps as much on the server as it may. Remove a tile to make room.'),
  account_suspended: () => t('This account is suspended by the person who runs this server.'),
  invalid_reset: () => t('This link is not valid: it may have been used or have expired.'),
  invalid_language: () => t('This language cannot be chosen.'),
  invalid_timezone: () => t('That is not a time zone. Choose one from the list.'),
  // Passkeys; entry/passkeys.ts has its own words for the rest of their codes.
  bad_passkey: () => t("That passkey didn't sign you in. Try again, or sign in with your password."),
  passkeys_off: () => t('This server offers no passkeys now. Sign in with your password.'),
  too_many_passkeys: () => t('An account has at most 10 passkeys. Remove one to add another.'),
  // Sign-in through another service; entry/signing-in/providers.tsx has its own words where a place knows better.
  oidc_off: () => t('This server offers no sign-in through another service.'),
  unknown_provider: () => t('This server offers no sign-in through this service.'),
  oidc_unreachable: () => t("The other service doesn't answer right now. Try again in a while."),
  confirmation_required: () => t("Confirm that it's you first: sign in again with the service you use for this board."),
  has_password: () => t('Your board has a password: enter it instead.'),
  no_sign_in: () => t('Your board has no sign-in with this service.'),
  identity_exists: () => t('Your account has a sign-in with this service already. Remove it first to add another.'),
  last_sign_in: () => t('This is the last way into your account, so it stays. Add another sign-in first.'),
  no_identity: () => t('The sign-in with the other service is over: it waited more than 15 minutes, or it was not started here. Start again.'),
  identity_expired: () => t('The sign-in with the other service is over: it waited more than 15 minutes, or it was not started here. Start again.'),
  identity_taken: () => t('Another account uses this sign-in already. Sign in with it instead.'),
  identity_mismatch: () => t('This sign-in was started for another invitation or sign-up. Start again.'),
  // Asking the people who have a tile.
  may_not_ask: () => t('Only the tile’s owner and people who may change it can ask the others.'),
  ask_text: () => t('A question has at most {max} characters.', { max: ASK_TEXT_MAX }),
  ask_answers: () => t('A question has {min} to {max} answers, each different from the others.', { min: ASK_ANSWERS_MIN, max: ASK_ANSWERS_MAX }),
  ask_link: () => t('A question and its answers may not hold a web or mail address, a @name or a /command.'),
  ask_until: () => t('Choose a time that lies ahead, within the next {n} days.', { n: ASK_DAYS_MAX }),
  ask_need: () => t('So many yes cannot come from the people you ask.'),
  nobody_asked: () => t('Choose whom you want to ask.'),
  too_many_asked: () => t('One question goes to at most {max} people.', { max: ASK_PEOPLE_MAX }),
  cannot_ask: () => t('One of them cannot be asked any more. Close this window and open it again to see whom you can ask.'),
  asked_enough: () => t('You asked one of them {n} times today. Ask again tomorrow, or leave that person out.', { n: ASKS_PER_DAY_TO_ONE }),
  too_many_open: () => t('This tile has {n} open questions already. Close one first.', { n: ASK_OPEN_MAX }),
  too_many_asks: () => t('You sent {n} questions today. Ask again tomorrow.', { n: ASKS_PER_DAY }),
  ask_change: () => t('What the first yes should enter is no change this tile can take.'),
  ask_place: () => t('The place in the tile where the first yes would be entered is gone, or filled already.'),
  ask_ended: () => t('This question is settled already.'),
  nobody_left: () => t('Nobody is left whom you can ask again now.'),
  // Wishing for a change of somebody else's tile, and what its owner makes of it.
  wish_text: () => t('A wish has at most {max} characters.', { max: WISH_MAX }),
  wish_link: () => t('A wish may not hold a web or mail address, a @name or a /command.'),
  wish_own_tile: () => t('This tile is yours: tell your builder what should be different.'),
  cannot_wish: () => t('The tile’s owner takes no wishes from you.'),
  wish_too_many: () => t('You have as many open wishes for this tile as one can have. Wait for its owner, or take one back.'),
  wished_enough: () => t('You asked and wished as much from this person today as one can. Wish again tomorrow.'),
  wish_taken: () => t('The builder has this wish already.'),
  wish_in: () => t('This wish is in the tile already.'),
  still_building: () => t('The builder is still at work. Try again when it has finished.'),
  tile_changed: () => t('The tile has changed meanwhile. Look at it once more.'),
  not_withheld: () => t('Everybody has this version already.'),
  no_way_back: () => t('The version of the others is not known here. Choose it in the tile’s history.'),
  // Administrators, page accounts, the first visit.
  not_admin: () => t('Only the administrators of this server may do this.'),
  invitation_ended: () => t('This invitation was used, withdrawn or ran out already.'),
  unknown_invitation: () => t('There is no such invitation.'),
  unknown_account: () => t('There is no such account.'),
  invalid_note: () => t('This note cannot be used.'),
  not_failed: () => t('The last try to make this workspace has not failed: it is still going, it ended well, or there was none.'),
  no_provisioner: () => t('This server makes no workspaces by itself: make it on the server with scripts/add-workspace.'),
  not_a_person: () => t('Only a person can create a page account.'),
  too_many_page_accounts: () => t('You manage as many page accounts as you can.'),
  last_manager: () => t('A page account needs at least one manager; add another one first.'),
  // Deleting an account retires its handle for 12 months: at most 5 page accounts a day, so that making
  // and deleting them cannot retire handles in a loop.
  page_accounts_today: () => t('You can make at most 5 page accounts in 24 hours. Try again later.'),
  // Only a page account's owner removes another manager or deletes it.
  not_owner: () => t('Only the owner can remove managers or delete this page account.'),
  workspace_still_listed: () => t('A provisioner still reports this workspace on its machine. It can be marked removed once its report no longer names it.'),
  unknown_page_account: () => t('You manage no page account with this handle.'),
  unknown_user: () => t('Nobody here has that handle. Ask them for it: it starts with @.'),
  other_server: () => t('That address is on another server. Here you can only name people who have an account on this one.'),
  // Tiles between servers.
  no_address: () => t('Name somebody on another server by their full address, such as {example}.', { example: '@mira@tilee.example' }),
  stays_here: () => t('Only a tile with a page of its own can go to another server.'),
  own_build_changed: () => t('This server runs a changed Tilee, and those cannot share with others.'),
  server_unknown: () => t('That server did not answer as a Tilee that shares with others. Check the address, or ask the person for it.'),
  server_doubted: () => t('That server shows another key than before. The administrator of this server has to look at it first.'),
  server_changed: () => t('That server says it runs a changed Tilee, and those cannot share with others.'),
  server_blocked: () => t('The administrator of this server does not allow sharing with that one.'),
  already_shared: () => t('This tile is shared with that person or offered to them already.'),
  too_many_far: () => t('This tile is shared with as many people on other servers as it can be.'),
  confirm_late: () => t('That took too long, so nothing was shared. Look at it once more.'),
  confirm_changed: () => t('The tile or the other server changed meanwhile, so nothing was shared. Look at it once more.'),
  onboarding_done: () => t('The first visit is over already.'),
  // Publishing.
  source_exists: () => t('There is a source of this name already: end it first, or choose another name.'),
  too_many_sources: () => t('This account has as many sources as it may have: end one first.'),
  invalid_end: () => t('The last day must be today or later.'),
  unknown_source: () => t('This source was ended already.'),
  // Mail and codes, registering with an address, a forgotten password.
  codes_off: () => t('This server sends no e-mails, so no code can be sent.'),
  invalid_address: () => t("That doesn't look like an e-mail address. Check it for typos."),
  too_many_codes: () => t("We've already sent several codes to this address. Use the newest one, or wait an hour and try again."),
  too_many_mails: () => t('Many people are asking for a code right now, more than this server can send. Try again in an hour.'),
  mail_unavailable: () => t("We can't send e-mails right now. Please try again in a few minutes."),
  no_challenge: () => t('This page has expired. Enter your e-mail address again to get a new code.'),
  code_expired: () => t('That code has expired. Ask for a new one: it only takes a moment.'),
  already_verified: () => t('This code was used already.'),
  wrong_code: () => t("That code isn't right."),
  too_soon: () => t('Wait a moment before the code is sent again.'),
  too_many_checks: () => t('Too many handles were checked. Wait a minute.'),
  address_required: () => t('This invitation asks for your e-mail address first. Load the page again.'),
  address_taken: () => t('This address already has an account. Sign in instead.'),
  same_address: () => t('This is your address already.'),
  invalid_password: () => t('The password must have at least {n} characters.', { n: 10 }),
  no_privacy: () => t('This server has no privacy notice.'),
  no_imprint: () => t('This server has no imprint.'),
  // An account is made only with the terms' acceptance, where the server has terms.
  no_terms: () => t('This server has no terms of use.'),
  terms_required: () => t('Accept the terms of use to create your board.'),
  // The hub has another text of the terms than the one the page showed.
  terms_changed: () => t('The terms of use changed while this page was open: read them again, then accept them.'),
  not_from_workspace: () => t('This request must come through the board’s own address.'),
  // Agents, sign-ins, checks.
  invalid_agent: () => t('This AI cannot be chosen here.'),
  unknown_agent: () => t('This AI is not offered here.'),
  not_installed: () => t('This AI is not offered here.'),
  unknown_program: () => t('This AI is not offered here.'),
  comes_again: () => t('Its program is being installed again after an update of this server. Try it again once it is there.'),
  notes_working: () => t('Your assistant is working. Try again when it has answered.'),
  notes_changed: () => t('This was changed in the meantime. You see it as it is now.'),
  notes_gone: () => t('This is no longer in the notes.'),
  notes_invalid: () => t('This cannot be written into the notes.'),
  notes_full: () => t('This is more than the notes can hold. Make it shorter, or delete something first.'),
  notes_kept: () => t('Some of it could not be deleted from here. Your assistant can delete it when you ask it to.'),
  notes_unavailable: () => t('The notes cannot be read now. Try again in a moment.'),
  note_too_long: () => t('This note is too long to be shown. Make it shorter first.'),
  own_notes: () => t('You always see your own notes; show them to other people.'),
  not_wanted: () => t('This person does not want to be shown notes by you.'),
  too_many_readers: () => t('You can show notes to at most {n} people.', { n: 30 }),
  too_many_shown: () => t('You can show one person at most {n} notes.', { n: 200 }),
  people_only: () => t('Only a person shows their notes to somebody, not a page account.'),
  no_notes: () => t('This board has no assistant.'),
  too_many_wishes: () => t('As many assistants as can have words of their own have them. Empty those of one you no longer need.'),
  workspace_offline: () => t('Your AI is offline. Try again once it is back.'),
  workspace_starting: () => t('Your AI is starting. Try again in a moment.'),
  workspace_not_protected: () => t('This server needs an update first. Ask your administrator.'),
  not_protected: () => t('This server needs an update first. Ask your administrator.'),
  login_in_progress: () => t('A sign-in is already running; finish or cancel it first.'),
  login_ended: () => t('This sign-in has ended.'),
  unknown_login: () => t('This sign-in has ended. Start it again.'),
  too_many_logins: () => t('Too many sign-ins were started. Wait 10 minutes, then try again.'),
  not_waiting_for_code: () => t('This sign-in is not waiting for a code right now.'),
  code_too_large: () => t('That is too long. Paste only the code.'),
  link_host_not_allowed: () => t('The link is not the sign-in page of the AI’s maker; the sign-in has ended.'),
  agent_unavailable: () => t('Your AI is paused, or the time you chose for it is up.'),
  no_active_agent: () => t('Connect an AI and choose it for the chat first.'),
  agent_took_over: () => t('Another AI took over the chat by itself when yours was signed out; choose the AI for routines in {place} first.', { place: settingsPlace('agents') }),
  check_in_progress: () => t('A check is going; wait until it is done.'),
  check_ended: () => t('This check has ended.'),
  no_check: () => t('This AI has not been checked yet.'),
  unknown_check: () => t('There is no such check.'),
  nobody_signs_in: () => t('Nobody signs in to the AI of this server: whoever runs the server decides who may use it.'),
  model_not_yours: () => t('This AI model of the server is not there for you, or not any longer. Choose another one.'),
  model_spent: () => t('What you can spend on this AI model this month does not reach for this. Choose another one, or wait until next month.'),
  no_model: () => t('This server has no AI of its own.'),
  model_away: () => t('The AI of this server is not there at the moment, or is just starting. Try again in a few minutes.'),
  model_computer_off: () => t('The computer that has the AI of this server is switched off or asleep. Try again once it is back.'),
  model_broke_off: () => t('The AI of this server broke off. Try again.'),
  model_refused: () => t('The AI of this server did not take this. Mostly it is too long for it.'),
  model_misconfigured: () => t('The AI of this server does not answer as it should. Whoever runs the server finds the reason in its log.'),
  too_many_at_once: () => t('The AI of this server is still busy with other questions of yours. Try again once they are answered.'),
  // The models of the server, for administrators.
  invalid_key: () => t('OpenRouter does not take this key. Copy it once more from openrouter.ai, under Keys.'),
  key_missing: () => t('A paid model needs a key from OpenRouter.'),
  provider_away: () => t('OpenRouter does not answer at the moment. Try again in a few minutes.'),
  unknown_model: () => t('OpenRouter does not have this model any longer.'),
  invalid_limit: () => t('Whole dollars, from {least} to {most}.', { least: 1, most: 1000 }),
  invalid_model_title: () => t('The name may have at most {n} characters.', { n: MODEL_TITLE_MAX }),
  model_title_taken: () => t('Another AI model of this server is called that already.'),
  model_set_up: () => t('This model was set up with the server itself (MODEL_URL), and is taken away there.'),
  // The plain chat.
  unknown_talk: () => t('There is no such conversation. It may have been deleted.'),
  talk_full: () => t('This conversation is as long as one can be. Go on in a new one.'),
  too_many_talks: () => t('You have as many conversations as this server keeps for one person. Delete some that you no longer need.'),
  talk_underway: () => t('An answer is being written in this conversation. Wait for it, or stop it first.'),
  nothing_to_check: () => t('A check cannot confirm anything of this AI here: each point is not built yet, not possible with it, or open by your choice.'),
  run_in_progress: () => t('A run is going or waiting; check once it has ended.'),
  // The chat and its files.
  empty_message: () => t('Write something first.'),
  message_too_long: () => t('This message is too long.'),
  queue_full: () => t('Messages are already waiting; send this one when your AI has caught up.'),
  run_ended: () => t('This run is already over.'),
  unknown_run: () => t('There is no such run.'),
  command_with_attachments: () => t('A command of the board takes no files; send the files in a message of their own.'),
  too_many_attachments: () => t('This message carries more files than it may.'),
  too_large: () => t('This file is too large.'),
  uploads_full: () => t('Too many files are waiting already; send what is attached first, or remove some.'),
  upload_incomplete: () => t('The file did not arrive whole; attach it again.'),
  unknown_upload: () => t('A file of this message is not waiting at the server any more; attach it again.'),
  no_file_space: () => t('You can attach files once this server is updated. Ask your administrator.'),
  over_allowance: () => t('Your space for files and the database is full. Make room first.'),
  // Routines.
  too_many_routines: () => t('You have as many routines as you can have.'),
  unknown_routine: () => t('There is no such routine.'),
  routine_running: () => t('A routine run is still going; wait until it ends.'),
  daily_limit: () => t('Your routines ran as often as they may today; they wait for tomorrow.'),
  not_approved: () => t('This routine waits for you to allow it in the routines panel; it does not run before that.'),
  approval_needs_user: () => t('Only you can allow this, in Routines; a routine your AI makes or changes waits for that.'),
  writes_need_user: () => t('Only you can let a routine write a shared tile, in the routines panel.'),
  widget_has_routine: () => t('This tile is kept current by another routine already; a tile has one routine of its own.'),
  // What must fit.
  unknown_rule: () => t('There is no such rule any more.'),
  too_many_rules: () => t('You have as many rules as you can have. Delete one you no longer need first.'),
  rule_watched: () => t('This rule is watched already.'),
  rule_unchecked: () => t('This rule cannot be checked as your tiles are now.'),
  // Widgets, their data, the board.
  unknown_widget: () => t('There is no such tile.'),
  read_only: () => t('This is read-only for you.'),
  // A line of Today that was finished there.
  line_changed: () => t('This has changed. Open the tile.'),
  // A file for a tile that reads its kind by itself.
  no_reader: () => t('The tile does not read this kind of file by itself any more.'),
  intake_busy: () => t('Other files are still being read. Try again in a moment.'),
  // A change of a tile that the assistant proposed.
  not_kept: () => t('This is no longer kept.'),
  line_not_kept: () => t('This can no longer be undone from Today. Open the tile.'),
  tile_busy: () => t('Others are changing this tile right now. Try again in a moment.'),
  owner_full: () => t('There is no room left for this tile’s data. Its owner has to make some first.'),
  forbidden: () => t('You may no longer change this data.'),
  storage_full: () => t('There is no room left for your tiles’ data. Delete some first.'),
  no_refresh_script: () => t('This tile has no refresh script.'),
  refresh_timeout: () => t('There was no answer in time.'),
  unknown_commit: () => t('This version is not in the history.'),
  not_in_now: () => t('This tile is not in Today.'),
  no_connect_script: () => t('This tile has no connect script now. Ask the builder to add one.'),
  connect_in_progress: () => t('A connection is already running; finish or cancel it first.'),
  connect_ended: () => t('This connection has ended. Start it again.'),
  unknown_connect: () => t('This connection has ended. Start it again.'),
  too_many_connects: () => t('Too many connections were started. Wait 10 minutes, then try again.'),
  link_not_allowed: () => t('The site gave a link that is not a safe https address; the connection has ended.'),
  image_too_large: () => t('The picture is too large.'),
  invalid_image: () => t('This picture cannot be used.'),
  invalid_theme: () => t('This look cannot be used.'),
  // Sharing, lists, pages.
  unknown_list: () => t('There is no such list.'),
  list_full: () => t('This list has as many people as it can have.'),
  list_name_taken: () => t('You already have a list with this name.'),
  too_many_tile_chats: () => t('You have as many tile chats as you can have. Remove one to start another.'),
  too_many_lists: () => t('You have as many lists as you can have.'),
  own_list: () => t('You always see your own tiles; add other people to your lists.'),
  own_tile: () => t('You always see your own tiles; share them with other people.'),
  too_many_persons: () => t('A tile can be shared with at most 50 people one by one. Make a list of them instead.'),
  too_many_handles: () => t('That was many handles nobody has here. Try again in an hour.'),
  not_published: () => t('The builder is still working on this tile. You can share it when it is finished.'),
  pages_off: () => t('This server has no pages.'),
  memory_there: () => t('This tile is on your board already, or it waits under + among the tiles taken off the board.'),
  // A script of the person's own.
  script_title: () => t('A script has a name of 1 to {max} characters.', { max: SCRIPT_TITLE_MAX }),
  script_language: () => t('This page is out of date. Copy what you wrote, then load it again.'),
  script_code: () => t('Write the script first.'),
  script_code_long: () => t('The script is too long: it can have at most {max} characters.', { max: formatNumber(SCRIPT_CODE_MAX) }),
  script_every: () => t('This page is out of date. Copy what you wrote, then load it again.'),
  script_secrets: () => t('A script gets at most {max} keys, each by its name.', { max: MAX_SECRETS }),
  runner_before_scripts: () => t('Your own scripts run once this server has been updated; if your AI runs on your own computer, update it there.'),
  owner_only: () => t('This tile is for you alone and cannot be shared.'),
  site_page_only: () => t('A site is shown to others only on your page, at its own address. Put it on your page instead.'),
  invalid_host: () => t('That is not a host name such as example.org or example.org:8443.'),
  no_data: () => t('This tile shows another site and has no data, so it cannot have a push address.'),
  too_many_pushes: () => t('Too many pushes to this address; try again in a minute.'),
  too_many_streams: () => t('Too many open views of this page; try again later.'),
  too_many_requests: () => t('Too many requests; try again in a minute.'),
  speech_away: () => t("The server can't hear you right now. Try again in a moment, or type."),
  // Jobs.
  unknown_job: () => t('There is no such job.'),
  job_running: () => t('Another job is running; one runs at a time.'),
  job_ended: () => t('This job has ended; stop it if it still runs.'),
  job_changed: () => t('This job was changed after it was shown: its command, keys, limit or question are not the ones you saw; look at it again.'),
  not_running: () => t('This job is not running.'),
  invalid_input: () => t('This answer is not one the job takes. Pick another, then start it.'),
  answered: () => t('This request was answered already.'),
  builder_off: noBuilderSentence,
  request_expired: () => t('This request waited more than 24 hours and has ended; ask the builder again if you still want it.'),
  unknown_request: () => t('There is no such request.'),
  // The library and the gallery.
  not_prepared: () => t('Nothing is prepared for the gallery yet: the builder makes the copy first.'),
  consent_outdated: () => t('The text of the consent changed. Read it again before you offer.'),
  changed: () => t('This changed since it was shown. Look at it again.'),
  // Looks of the gallery and one's own.
  unknown_look: () => t('This look is no longer there.'),
  too_many_looks: () => t('Your board has as many looks of its own as it can have. Remove one in the settings, under Look, then try again.'),
  look_changed: () => t('You changed this look since you took it, so it was not replaced.'),
  look_taken: () => t('This look is still as you took it. Once you have changed its colours, its corners or its font, you can share yours.'),
  look_has_css: () => t('This look has CSS, which is for your own board only, so it cannot be shared.'),
  look_known: () => t('The gallery has a look with exactly these colours, corners and font already.'),
  // A tile's instructions for the assistant.
  no_playbook: () => t('This tile has no instructions for the assistant.'),
  playbook_broken: () => t('These instructions do not have the form instructions for the assistant must have, so they cannot be switched on. Ask your builder to write them again.'),
  playbook_busy: () => t('These instructions are being switched already. Wait for it.'),
  playbook_hidden: () => t('An administrator of this server hides the tile these instructions came with, so they stay off while it is hidden.'),
  playbook_not_seen: () => t('This tile comes with instructions for your assistant: read them and say whether your assistant may follow them.'),
  not_offerable: () => t('The copy cannot be offered as it is: the builder has to change it first.'),
  entry_removed: () => t('An administrator removed this entry from the gallery. Withdraw it first; a later offer is then a new entry.'),
  too_many_entries: () => t('You have as many entries in the gallery as an account may have. Withdraw one first.'),
  too_many_offers: () => t('You offered as often in the last hour as you may. Try again later.'),
  unknown_entry: () => t('This is no longer in the gallery.'),
  script_not_seen: () => t('This tile brings a script by someone else: look at it first, then take it.'),
  take_pending: () => t('One take is under way already. Try again once it is done.'),
  // A tile that knows its people is switched on only once the hub knows where its page came from.
  people_wait: () => t('This tile was just taken, and the board does not know yet where its page came from. Try again in a moment.'),
  invalid_query: () => t('Search for 1 to 500 characters.'),
  rate_limited: () => t('That was many searches in a short time. Wait a minute, then search again.'),
  // What the page sent was not as the hub expects: a fault of the page, or of an old one.
  invalid_body: () => t('The server could not take this as it is. Check what you entered and try again.'),
  invalid_json: () => t('The server could not read what this page sent. Load the page again and try again.'),
  invalid_layout: () => t('The server could not read what this page sent. Load the page again and try again.'),
  invalid_view: () => t('The server could not read what this page sent. Load the page again and try again.'),
  invalid_conversation: () => t('The server could not read what this page sent. Load the page again and try again.'),
  invalid_preview: () => t('The server could not read what this page sent. Load the page again and try again.'),
  invalid_widget_name: () => t('The server could not read what this page sent. Load the page again and try again.'),
  invalid_base: () => t('The server could not read what this page sent. Load the page again and try again.'),
  unknown_snapshot: () => t('The server could not read what this page sent. Load the page again and try again.'),
  method_not_allowed: () => t('The server could not read what this page sent. Load the page again and try again.'),
  invalid_name: () => t('This name cannot be used.'),
  payload_too_large: () => t('That is too large to send.'),
  forbidden_origin: () => t('The server refused a request from this page. Load the page again and try again.'),
  not_found: () => t('This is not there any more.'),
  internal_error: () => t('Something went wrong on the server. Try again in a moment.'),
  // Connectors and the tiles that run there.
  connector_not_for_page_account: () => t('A connector is for your own account only: go back to your own board first.'),
  too_many_connector_tokens: () => t('Enough keys were created for this account today. Try again tomorrow.'),
  invalid_home_address: () => t('That is not an address in a home network. Enter one address such as 192.168.1.20, or a network such as 192.168.1.0/24.'),
  hub_board: () => t('Your board has no AI of its own, so a connector would have nothing to run.'),
  connector_limit: () => t('An account has one connector. Remove it first to make another.'),
  name_taken: () => t('You have a connector of this name already.'),
  unknown_connector: () => t('This connector is not there any more.'),
  unknown_tile: () => t('This tile does not run at this connector any more.'),
  connector_refused: () => t('This tile cannot run at a connector as it is. Ask the builder what keeps it.'),
  no_files: () => t('The files of this tile have not arrived yet. Try again in a moment.'),
  digest_changed: () => t('The files of this tile changed while you were reading them. Look at them again.'),
  invalid_reaches: () => t('Enter one address for each place the tile wants to reach.'),
  connector_offline: () => t('Your connector is not connected. Start it, then try again.'),
  connector_missing: () => t('This tile runs at a connector you do not have yet. Make it in {place}.', { place: settingsPlace('connectors') }),
  connector_waits: () => t('Nothing of this tile runs at your connector until you allow its current files on the board.'),
  connector_not_published: () => t('This tile runs at your connector once the builder has finished it.'),
  not_this_connector: () => t('This connector does not run this tile.'),
  // Apps with access (Authorize.tsx): why an app's request cannot be asked about or allowed.
  page_account: () => t('You are acting for a page account. An app gets access to your own account only: switch back to it first.'),
  too_many_apps: () => t('Your board has as many apps with access as it may. Remove one in {place} first.', { place: settingsPlace('apps') }),
  unknown_app: () => t('This server does not know this app: it did not register here, or its address names no app.'),
  app_unreadable: () => t('This server could not read what the app says about itself at its address. Try again in a while; if it goes on, the app has to fix it.'),
  return_address: () => t('This app wants to send you back to an address this server does not allow, so it gets no access. Nothing was sent to it.'),
  // Downloading one's tiles: the limit is the person's, over all their accounts, and a download the workspace did not answer counts.
  too_many_exports: () => t('You can download tiles 6 times an hour, for all your accounts together; a download that did not come in time counts too. Try again later.'),
  export_too_large: () => t('Your board holds more than one download can take (1 GB with its data).'),
};

/**
 * The hub's reasons for refusing a display name or a note (shell/src/shared/names.ts), which come as
 * `invalid_body`, `invalid_name` or `invalid_note`: each has the page's own sentence.
 */
const REASONS: Record<string, () => string> = {
  'the name must not be empty': () => t('The name must not be empty.'),
  'the name may not contain "@": that is how handles are written': () => t('The name may not contain "@": that is how handles are written.'),
  'the name may not contain brackets': () => t('The name may not contain brackets.'),
  'the name may not contain control characters, invisible characters or direction marks': () =>
    t('The name may not contain control characters, invisible characters or direction marks.'),
  // i18n-ignore
  [`the name may have at most ${DISPLAY_NAME_MAX} characters`]: () => t('The name may have at most {n} characters.', { n: DISPLAY_NAME_MAX }),
  'the note may not contain control characters, invisible characters or direction marks': () =>
    t('The note may not contain control characters, invisible characters or direction marks.'),
  // i18n-ignore
  [`the note may have at most ${NOTE_MAX} characters`]: () => t('The note may have at most {n} characters.', { n: NOTE_MAX }),
};

/** The page's sentence for an error of the hub, if it has one: by the reason it names, else by its code. */
export function errorText(code: string, message: string): string | null {
  const reason = REASONS[message.replace(/^[a-z_.]+: /, '')];
  if (reason) return reason();
  return Object.hasOwn(ERROR_SENTENCES, code) ? (ERROR_SENTENCES[code]?.() ?? null) : null;
}

/** Why `name` cannot be a secret's name, in the page's words (the hub's secretNameProblem); null when it can. */
export function secretNameText(name: string): string | null {
  if (!SECRET_NAME_PATTERN.test(name)) return t('The name of a key is 2 to 64 capital letters, digits and underscores, starting with a letter, such as WEATHER_API_KEY.');
  const prefix = SECRET_RESERVED_PREFIXES.find((p) => name.startsWith(p));
  if (prefix) return t("The name of a key may not start with {prefix}: such a name could change how the server's tools run.", { prefix });
  if (SECRET_RESERVED_NAMES.includes(name)) return t("{name} cannot be the name of a key: it would change how the server's tools run.", { name });
  return null;
}
