// What the hub and the runner say to a person, in the page's language. Such a sentence comes as its
// English text and, beside it, `xSaid`: a code and its values. The
// page shows its own sentence for the code, made here with `t` like every other sentence of the
// page, and the English text for a code it does not know (a hub or a runner newer than the page),
// for a sentence that came without a code (a stored one, or one of a runner that sends none), and
// for one whose values do not fill its places. No sentence is ever recognised by its English words.
//
// The English here is exactly the hub's or the runner's (hub/src/said.ts, runner/src/said.ts);
// hub/test/said.test.ts checks every code of both against this table. A part of the hub or the
// runner has a heading of its own here, as there; the German is in de.ts under the same heading.

import { CHAT_COMMANDS, type Said } from '@tilee/hub/shared';
import { levelText, levelWord } from '../internet.ts';
import { language, t as translate, type Phrase } from './index.ts';

/** The values of a sentence, its inner sentences already in the page's words. */
type Values = Record<string, string | number>;

/**
 * `t` for a said's values, whose names are the hub's and the runner's: the typecheck still holds
 * every key to the catalog, and hub/test/said.test.ts holds the places to the hub's and the runner's
 * English.
 */
const t = translate as <K extends Phrase>(key: K, values?: Values) => string;

/** What the suggestions under the input say about each of the hub's chat commands; `/help` lists them too. */
export const COMMAND_TEXT: Record<(typeof CHAT_COMMANDS)[number]['name'], () => string> = {
  '/model': () => t('Sets the model of this conversation, or shows it'),
  '/effort': () => t('Sets the thinking level of this conversation, or shows it'),
  '/web': () => t('Sets how much internet the assistant has, or shows it'),
  '/new': () => t('The next message starts a new conversation'),
  '/stop': () => t('Stops the run that is going here'),
  '/help': () => t('Lists these commands'),
};

/** The answer to `/help`, in Markdown, as the hub writes it. */
function helpText(): string {
  return [
    t('Commands:'),
    '',
    ...CHAT_COMMANDS.map((c) => {
      const text = COMMAND_TEXT[c.name]();
      // i18n-ignore: a line of the list, its words are the command's sentence
      return `- \`${c.usage}\`: ${text.charAt(0).toLowerCase()}${text.slice(1)}.`;
    }),
    '',
    t('Anything else that starts with `/` goes to the agent as it is, for its own commands and your skills.'),
  ].join('\n');
}

/** A sentence put in front of another: without its closing stop, with a capital first letter. */
function lead(text: string | number): string {
  const bare = String(text).replace(/[.;\s]+$/, '');
  return bare.charAt(0).toUpperCase() + bare.slice(1);
}

/** The levels of internet in a sentence, by their words. */
const word = (v: Values, name: string): string => levelWord(String(v[name] ?? ''));
const levels = (v: Values, ...names: string[]): Values => ({ ...v, ...Object.fromEntries(names.filter((n) => n in v).map((n) => [n, word(v, n)])) });

const JOINED = ['a', 'b', 'c', 'd', 'e', 'f'];

/**
 * The values as the places of a sentence want them. A value that did not come stays a place in the
 * sentence, and then `render` gives the English text instead.
 */
const vals = <T,>(values: Values): T => values as T;

/** The page's sentence for each code, read in the page's language when it is called. */
export const SAID_SENTENCES: Partial<Record<string, (values: Values) => string>> = {
  // --- Sentences one after another (hub) -------------------------------------------------------
  sentences: (v) =>
    JOINED.filter((n) => n in v)
      .map((n) => String(v[n]))
      .join(' '),

  // --- The chat (hub) ---------------------------------------------------------------------------
  'chat.new_conversation': () => t('New conversation'),
  'chat.suggestion_only': () => t('I have a suggestion for the builder.'),
  'chat.offers_only': () => t('I found something in the gallery that may fit.'),
  'chat.copy_only': () => t('The copy for others is ready.'),
  'chat.playbooks_only': () => t('I changed the instructions for the assistant.'),
  'chat.contents_only': () => t('I changed what is in a tile.'),
  'chat.proposed_only': () => t('I prepared a change of a tile. It is not in the tile until you take it over on your board.'),
  'chat.signed_in': (v) => t('Signed in to {agent} again. Send your message again to go on.', v),
  'chat.took_over': (v) => t('{agent} answers the chat now, because {from} was signed out. Routines do not run with {agent} until you choose it.', v),
  'chat.agent_gone': (v) => t('{next} takes the place of {agent} here: sign in to it in Settings, Your AI, to choose it.', v),
  'chat.agent_not_offered': (v) => t('{agent} is not offered here, so this run did not finish. Choose another agent and send your message again.', v),
  'chat.auth': (v) => t('Your sign-in to {agent} has ended. Sign in again, then send your message again.', v),
  'chat.policy': (v) =>
    t('The organisation that pays for your subscription has switched {agent} off for your account, so it cannot answer. Its administrators can allow it again; until then, choose another agent in Settings, Your AI.', v),
  'chat.routine_proposed': () => t('This run proposed a routine, or a change to one. It does not run until you allow it.'),
  'chat.effort_ignored.builder': (v) =>
    t('{agent} did not accept the thinking level “{effort}”, so this run used its own. It is the setting for the builder: change it in Settings, Models and internet, or with /effort.', v),
  'chat.effort_ignored.assistant': (v) =>
    t('{agent} did not accept the thinking level “{effort}”, so this run used its own. It is the setting for the assistant: change it in Settings, Models and internet, or with /effort.', v),
  'chat.effort_ignored.routine': (v) => t('{agent} did not accept the thinking level “{effort}”, so this run used its own. It is the setting for routines: change it in Settings, Models and internet.', v),
  'chat.model_short': (v) => t('{agent} does not take the thinking level “{effort}” with the model “{model}”, whose name ends in another level, so this run used “{short}” at “{effort}”.', v),
  'chat.model_refused.builder': (v) => t('{agent} refused the model “{model}”, the setting for the builder. Choose another in Settings, Models and internet, or with /model.', v),
  'chat.model_refused.assistant': (v) => t('{agent} refused the model “{model}”, the setting for the assistant. Choose another in Settings, Models and internet, or with /model.', v),
  'chat.model_refused.routine': (v) => t('{agent} refused the model “{model}”, the setting for routines. Choose another in Settings, Models and internet.', v),
  'chat.reverted': (v) => t('The assistant changed files it may not change, so they were put back: {files}.', v),
  'chat.reverted_moved': (v) =>
    t('The assistant changed files it may not change, so they were put back: {files}. The new ones among them were moved to {folder}/, where nothing is deleted; the builder can look at them there.', v),
  'chat.attachment_dropped.one': (v) =>
    t('Not passed on to the agent, because it waited more than a day for your workspace: {files}. Attach it again if you still want the agent to have it.', v),
  'chat.attachment_dropped.many': (v) =>
    t('Not passed on to the agent, because it waited more than a day for your workspace: {files}. Attach them again if you still want the agent to have them.', v),
  'chat.stopped': () => t('Stopped.'),
  'chat.not_available': () => t('Not started: the agent is not available.'),
  'chat.run_failed': () => t('The run failed.'),
  'chat.message_gone': () => t('The message of this run is no longer there.'),
  'chat.routine_not_allowed': () => t('Not started: the routine waits for you to allow it.'),
  'chat.runner_before_look': () =>
    t('Not started: this routine goes through the notes and changes none of them, which needs the current version of your workspace. A workspace on your own computer takes it once you update it there.'),
  'chat.not_started': (v) => t('Not started. {reason}', v),
  'chat.internet_stopped': () => t('Stopped at once: the workspace gave this run more internet than you chose.'),
  'chat.cancelled_before': () => t('Cancelled before it started.'),
  'chat.stopped_offline': () => t('Stopped here. The workspace is offline, so the agent may still finish there.'),
  'chat.not_started_by_workspace': () => t('The workspace did not start the run.'),
  'chat.no_answer': () => t('The workspace did not answer.'),
  'chat.stale': (v) => t('No word from the workspace for {n} minute, so the run was given up.|No word from the workspace for {n} minutes, so the run was given up.', v),
  'chat.internet.less.off': (v) => t('{agent} cannot do “{asked}”; this run had no internet.', levels(v, 'asked')),
  'chat.internet.less.search': (v) => t('{agent} cannot do “{asked}”; this run searched only.', levels(v, 'asked')),
  'chat.internet.less.sites': (v) => t('{agent} cannot do “{asked}”; this run searched and opened pages on your sites only.', levels(v, 'asked')),
  'chat.internet.less_note.off': (v) => t('{reason}; this run had no internet.', { reason: lead(v.reason ?? '') }),
  'chat.internet.less_note.search': (v) => t('{reason}; this run searched only.', { reason: lead(v.reason ?? '') }),
  'chat.internet.less_note.sites': (v) => t('{reason}; this run searched and opened pages on your sites only.', { reason: lead(v.reason ?? '') }),
  'chat.internet.more.search': (v) =>
    t('This run had more internet than you chose: you chose “{asked}”, and it searched only. It was stopped at once. Tell the administrator of this server.', levels(v, 'asked')),
  'chat.internet.more.sites': (v) =>
    t('This run had more internet than you chose: you chose “{asked}”, and it searched and opened pages on your sites only. It was stopped at once. Tell the administrator of this server.', levels(v, 'asked')),
  'chat.internet.more.open': (v) =>
    t('This run had more internet than you chose: you chose “{asked}”, and it could open any page. It was stopped at once. Tell the administrator of this server.', levels(v, 'asked')),
  'chat.internet.more_note.search': (v) =>
    t('This run had more internet than you chose: you chose “{asked}”, and it searched only. It was stopped at once. The workspace says: {note}. Tell the administrator of this server.', levels(v, 'asked')),
  'chat.internet.more_note.sites': (v) =>
    t(
      'This run had more internet than you chose: you chose “{asked}”, and it searched and opened pages on your sites only. It was stopped at once. The workspace says: {note}. Tell the administrator of this server.',
      levels(v, 'asked'),
    ),
  'chat.internet.more_note.open': (v) =>
    t('This run had more internet than you chose: you chose “{asked}”, and it could open any page. It was stopped at once. The workspace says: {note}. Tell the administrator of this server.', levels(v, 'asked')),

  // --- The chat's commands (hub) ----------------------------------------------------------------
  'chat.help': () => helpText(),
  'chat.command.no_agent': () => t('Connect an agent and choose it for the chat first: the model and thinking level belong to an agent.'),
  'chat.stop.nothing': () => t('Nothing is running in this conversation.'),
  'chat.stop.stopping': () => t('Stopping the run that is going.'),
  'chat.model.choices': (v) => t('Choices: {choices}; your account may offer other names too.', v),
  'chat.model.type_name': () => t('Type the name your account offers.'),
  'chat.model.uses.assistant': (v) => t('The assistant uses “{model}”.', v),
  'chat.model.uses.builder': (v) => t('The builder uses “{model}”.', v),
  'chat.model.uses_default.assistant': (v) => t('The assistant uses “{model}” (the default).', v),
  'chat.model.uses_default.builder': (v) => t('The builder uses “{model}” (the default).', v),
  'chat.model.uses_own.assistant': (v) => t("The assistant uses {agent}'s own default (the default).", v),
  'chat.model.uses_own.builder': (v) => t("The builder uses {agent}'s own default (the default).", v),
  'chat.model.reset.assistant': (v) => t('The assistant uses the default again: “{model}”.', v),
  'chat.model.reset.builder': (v) => t('The builder uses the default again: “{model}”.', v),
  'chat.model.reset_own.assistant': (v) => t("The assistant uses the default again: {agent}'s own.", v),
  'chat.model.reset_own.builder': (v) => t("The builder uses the default again: {agent}'s own.", v),
  'chat.model.invalid': (v) => t('“{name}” is not a model name.', v),
  'chat.model.set.assistant': (v) => t('The assistant now uses “{model}”. A larger model uses more of your allowance.', v),
  'chat.model.set.builder': (v) => t('The builder now uses “{model}”. A larger model uses more of your allowance.', v),
  'chat.effort.none': (v) => t('{agent} has no thinking level to choose.', v),
  'chat.effort.levels': (v) => t('Levels: {levels}.', v),
  'chat.effort.at.assistant': (v) => t('The assistant thinks at “{effort}”.', v),
  'chat.effort.at.builder': (v) => t('The builder thinks at “{effort}”.', v),
  'chat.effort.at_default.assistant': (v) => t('The assistant thinks at “{effort}” (the default).', v),
  'chat.effort.at_default.builder': (v) => t('The builder thinks at “{effort}” (the default).', v),
  'chat.effort.at_own.assistant': (v) => t("The assistant thinks at {agent}'s own level (the default).", v),
  'chat.effort.at_own.builder': (v) => t("The builder thinks at {agent}'s own level (the default).", v),
  'chat.effort.reset.assistant': (v) => t("The assistant thinks at {agent}'s own level again.", v),
  'chat.effort.reset.builder': (v) => t("The builder thinks at {agent}'s own level again.", v),
  'chat.effort.invalid': (v) => t('“{name}” is not a thinking level of {agent}.', v),
  'chat.effort.set.assistant': (v) => t('The assistant now thinks at “{effort}”. A higher level uses more of your allowance.', v),
  'chat.effort.set.builder': (v) => t('The builder now thinks at “{effort}”. A higher level uses more of your allowance.', v),
  'chat.web.builder': () =>
    t("The builder always has the internet: its commands and its web tools. `/web` in the assistant's conversation sets how much the assistant has; routines have theirs in Settings, Models and internet."),
  'chat.web.levels': () => t('Levels: off, search, sites, open.'),
  'chat.web.has': (v) => t('The assistant has “{level}”.', v),
  'chat.web.has_default': (v) => t('The assistant has “{level}” (the default).', v),
  'chat.web.set': (v) => t('The assistant now has “{level}”.', v),
  'chat.web.invalid': (v) => t('“{name}” is not a level.', v),
  'chat.web.no_sites': () => t('Your list of sites is empty: add sites in Settings, Models and internet.'),

  // --- The levels of internet (hub) -------------------------------------------------------------
  'internet.level.off': () => levelText('off'),
  'internet.level.search': () => levelText('search'),
  'internet.level.sites': () => levelText('sites'),
  'internet.level.open': () => levelText('open'),
  'internet.stricter.search.off': (v) => t('{agent} cannot be kept to searching; it will have no web tools.', v),
  'internet.stricter.sites.off': (v) => t('{agent} cannot limit pages to your sites; it will have no web tools.', v),
  'internet.stricter.sites.search': (v) => t('{agent} cannot limit pages to your sites; it will search only.', v),
  'internet.stricter.open.off': (v) => t('{agent} cannot open any page; it will have no web tools.', v),
  'internet.stricter.open.search': (v) => t('{agent} cannot open any page; it will search only.', v),
  'internet.stricter.open.sites': (v) => t('{agent} cannot open any page; it will search and open pages on your sites only.', v),
  'internet.refuses.off.0': (v) => t('{agent} cannot switch its web search off, so its runs will not start at “off”: choose another agent.', v),
  'internet.refuses.off.1': (v) => t('{agent} cannot switch its web search off, so its runs will not start at “off”: choose another agent, or the level “{a}”.', levels(v, 'a')),
  'internet.refuses.off.2': (v) =>
    t('{agent} cannot switch its web search off, so its runs will not start at “off”: choose another agent, or one of the levels “{a}” or “{b}”.', levels(v, 'a', 'b')),
  'internet.refuses.off.3': (v) =>
    t('{agent} cannot switch its web search off, so its runs will not start at “off”: choose another agent, or one of the levels “{a}”, “{b}” or “{c}”.', levels(v, 'a', 'b', 'c')),
  'internet.refuses.search.0': (v) => t('{agent} cannot be kept to searching, so its runs will not start at “search”: choose another agent.', v),
  'internet.refuses.search.1': (v) => t('{agent} cannot be kept to searching, so its runs will not start at “search”: choose another agent, or the level “{a}”.', levels(v, 'a')),
  'internet.refuses.search.2': (v) =>
    t('{agent} cannot be kept to searching, so its runs will not start at “search”: choose another agent, or one of the levels “{a}” or “{b}”.', levels(v, 'a', 'b')),
  'internet.refuses.sites.0': (v) => t('{agent} cannot limit pages to your sites, so its runs will not start at “sites”: choose another agent.', v),
  'internet.refuses.sites.1': (v) => t('{agent} cannot limit pages to your sites, so its runs will not start at “sites”: choose another agent, or the level “{a}”.', levels(v, 'a')),
  'internet.refuses.open.0': (v) => t('{agent} cannot open any page, so its runs will not start at “open”: choose another agent.', v),

  // --- How long an agent is available (hub) -----------------------------------------------------
  'access.time_up': (v) => t('The time you chose for {agent} is up. Sign in again in Settings, Your AI, to use it.', v),
  'access.paused': (v) => t('{agent} is paused. Resume it in Settings, Your AI, to use it again.', v),
  'access.skipped_time_up': (v) => t('Skipped: the time you chose for {agent} was up.', v),
  'access.skipped_paused': (v) => t('Skipped: {agent} was paused.', v),

  // --- Routines (hub) ---------------------------------------------------------------------------
  'routine.skipped.offline': () => t('Skipped: the workspace was offline.'),
  'routine.skipped.busy': () => t('Skipped: the previous routine run was still going.'),
  'routine.skipped.limit': (v) => t('Skipped: {n} routine runs today already; routines wait for tomorrow.', v),
  'routine.skipped.no_agent': () => t('Skipped: no agent was signed in to run it.'),
  'routine.skipped.unavailable': () => t('Skipped: the agent was paused.'),
  'routine.skipped.took_over': () => t('Skipped: another agent took over the chat by itself; routines wait until you choose the agent in Settings, Your AI.'),
  'routine.took_over': (v) => t('Skipped: {agent} took over the chat by itself when the agent you chose was signed out; routines wait until you choose an agent in Settings, Your AI.', v),

  // --- Guided sign-in and connecting a service (hub) --------------------------------------------
  'login.timeout': (v) => t('The sign-in took longer than {n} minute and was stopped.|The sign-in took longer than {n} minutes and was stopped.', v),
  'login.link_not_allowed': (v) =>
    t("{agent} showed a sign-in link that is not its vendor's sign-in page, so the board does not show it. Sign in from a terminal in the workspace instead, as the CLI's own user; Settings, Your AI, says at its foot how to open one.", v),
  'login.cancelled': () => t('The sign-in was cancelled.'),
  'login.not_started': () => t('The workspace could not start the sign-in.'),
  'login.offline': () => t('The workspace went offline, so the sign-in stopped. Try again once it is back.'),
  'connect.timeout': (v) => t('The connection took longer than {n} minute and was stopped.|The connection took longer than {n} minutes and was stopped.', v),
  'connect.link_not_https': () => t('The connect script showed a link that is not a plain https address, so the board does not show it. Ask your agent to fix the tile’s connect script.'),
  'connect.cancelled': () => t('The connection was cancelled.'),
  'connect.not_started': () => t('The workspace could not start the connect script.'),
  'connect.offline': () => t('The workspace went offline, so the connection stopped. Try again once it is back.'),
  'trigger.timeout': (v) => t('The workspace did not answer within {n} second.|The workspace did not answer within {n} seconds.', v),

  // --- "Check": why a check ended without a result (hub) ----------------------------------------
  'checks.timeout': (v) => t('The check did not report within {n} minute, so it was given up.|The check did not report within {n} minutes, so it was given up.', v),
  'checks.no_answer': () => t('The check did not start: the workspace did not answer.'),
  'checks.refused': (v) => t('The check did not start: {reason}', v),
  'checks.refused_default': () => t('The check did not start: the workspace refused it'),

  // --- Jobs (hub) ---------------------------------------------------------------------------------
  'jobs.stopped': () => t('Stopped.'),
  'jobs.stopped_offline': () => t('Stopped while the workspace was not connected.'),
  'jobs.no_end_hours': (v) => t('It did not report its end within its limit of {n} h; the workspace may have restarted.', v),
  'jobs.no_end_minutes': (v) => t('It did not report its end within its limit of {n} min; the workspace may have restarted.', v),

  // --- The share log (hub) ----------------------------------------------------------------------
  'share.list_deleted': (v) => t('Stopped sharing with the list {list}: the list was deleted', v),
  'share.list_stopped': (v) => t('Stopped sharing with the list {list}', v),
  'share.list_shared_edit': (v) => t('Shared with the list {list}, who can tick and add', v),
  'share.list_shared': (v) => t('Shared with the list {list}', v),
  'share.list_now_edit': (v) => t('The list {list} can now tick and add', v),
  'share.list_now_view': (v) => t('The list {list} can now only view', v),
  'share.person_shared_edit': (v) => t('Shared with {name} (@{handle}), who can tick and add', v),
  'share.person_shared': (v) => t('Shared with {name} (@{handle})', v),
  'share.person_now_edit': (v) => t('{name} (@{handle}) can now tick and add', v),
  'share.person_now_view': (v) => t('{name} (@{handle}) can now only view', v),
  'share.person_stopped': (v) => t('Stopped sharing with {name} (@{handle})', v),
  'share.person_left': (v) => t('{name} (@{handle}) no longer wants to see what you share', v),
  'share.instance_shared_edit': () => t('Shared with everyone on this server, who can tick and add'),
  'share.instance_shared': () => t('Shared with everyone on this server'),
  'share.instance_now_edit': () => t('Everyone on this server can now tick and add'),
  'share.instance_now_view': () => t('Everyone on this server can now only view'),
  'share.instance_stopped': () => t('Stopped sharing with everyone on this server'),
  'share.page_on': () => t('Put on your page'),
  'share.page_off': () => t('Taken off your page'),
  'share.link_replaced': () => t('Replaced the public link with a new one; the old link stopped working'),
  'share.link_created': () => t('Created a public link'),
  'share.link_revoked': () => t('Revoked the public link'),
  'share.unpublished': () => t('Stopped sharing: the tile is no longer in the published board, or cannot be shown there'),
  'share.people_on': () => t('The tile may now know the people it is shared with, each by their own answer'),
  'share.people_off': () => t('The tile no longer knows the people it is shared with; their answers and marks are gone'),
  'share.people_ended_lists': () => t('The tile no longer knows its people: it is no longer shared with anyone by name; their answers and marks are gone'),
  'share.people_ended_instance': () => t('The tile no longer knows its people: it is shared with everyone on this server; their answers and marks are gone'),
  'share.people_ended_page': () => t('The tile no longer knows its people: its page is no longer the one you switched it on for; their answers and marks are gone'),

  // --- Problems of the board (hub) ---------------------------------------------------------------
  'problem.file_missing': () => t('file not found'),
  'problem.not_a_file': () => t('is not a file'),
  'problem.theme_missing': () => t('file not found; using the default theme'),
  'problem.invalid_json': (v) => t('is not valid JSON: {error}', v),
  'problem.not_object': () => t('must be a JSON object'),
  'problem.theme_not_object': () => t('must be a JSON object; using the default theme'),
  'problem.version': (v) => t('version must be 1, found {found}', v),
  'problem.title_missing': (v) => t('title is missing; showing "{title}"', v),
  'problem.title_empty': () => t('title must be a non-empty string'),
  'problem.unknown_field': (v) => t('{field} is not a known field and is ignored', v),
  'problem.more_fields': (v) => t('and {n} more fields that are not known and are ignored', v),
  'problem.more_fields_in': (v) => t('and {n} more fields in {where} that are not known and are ignored', v),
  'problem.more_problems': (v) => t('and {n} more problems in this file', v),
  'problem.widget_name': () => t('is not a valid widget name: use lowercase letters, digits and hyphens, start with a letter or digit, at most 40 characters'),
  'problem.unknown_widget': (v) => t('{where}.widget: unknown widget "{name}" (no widgets/{name}/ directory)', v),
  'problem.not_own_on_page': (v) => t('{where}.widget: "{name}" is someone else\'s widget; a page shows only your own, so it is not shown there', v),
  'problem.overlaps': (v) => t('{where} ("{name}") overlaps {other} ("{otherName}"); it is not shown', v),
  'problem.topic_shape': (v) => t('{where} ("{name}") holds its other tiles in "subTiles", the shape from before folders: it shows alone until your workspace has started with the current version, which a workspace on your own computer takes once you update it there', v),
  'problem.embed_html': () => t('an embed shows its address, not a document; this file is ignored'),
  'problem.embed_no_url': () => t('an embed needs "embed": { "url": "https://..." }'),
  'problem.embed_not_read': () => t('embed is only read when "kind" is "embed"; it is ignored'),
  'problem.embed_refresh': () => t('an embed has no data, so its refresh is ignored'),
  'problem.embed_connect': () => t('an embed has no data, so its connect is ignored'),
  'problem.embed_queries': () => t('an embed has no data, so its queries and jobs are ignored'),
  'problem.site_no_name': () => t('a site needs "site": the name of its folder under sites/'),
  'problem.site_not_read': () => t('site is only read when "kind" is "site"; it is ignored'),
  'problem.site_no_data': () => t('a site has no data, so its refresh, connect, queries and jobs are ignored'),
  'problem.memory_no_data': () => t('a tile of what the assistant knows has no data and no script; all it needs beside "kind" is its title and size, and the rest is ignored'),
  'problem.memory_html': () => t('this tile shows what the assistant knows, not a document; this file is ignored'),
  'problem.memory_twice': (v) => t('a board has one tile of what the assistant knows, and "{name}" is it; this one is not shown', v),
  'problem.people_not_true': () =>
    t('"people" is true (the tile is made to know the people it is shared with; its owner switches that on in the share dialog) or left out; it is ignored'),
  'problem.takes': (v) => t('"takes" is one line of at most {n} characters that says what the assistant can put into the tile from a file or a picture; it is ignored', v),
  'problem.people_kind': () => t('only a tile with a page of its own can know its people; "people" is ignored'),
  'problem.runs_at_name': () => t("runsAt is the name of one of your connectors (lower-case letters, digits and -, starting with a letter, at most 40 characters); the refresh script runs nowhere until it is"),
  'problem.runs_at_no_refresh': () => t("runsAt says where a refresh script runs, and this tile has none; it is ignored"),
  'problem.reaches_without_runs_at': () => t("reaches is read only with runsAt; it is ignored"),
  'problem.runs_at_while_asleep': () => t("a tile that runs at a connector never wakes the workspace, so whileAsleep is ignored"),
  'problem.runs_at_queries': () => t("the queries of a tile that runs at a connector read the workspace database, which its script at the connector cannot write"),
  'problem.runs_at_database': () => t("a connector has no database, so a tile that runs there cannot use one (refresh.database); its script runs nowhere until that goes"),
  'problem.runs_at_files': () => t("a connector has no file space, so a tile that runs there cannot write one (refresh.files); its script runs nowhere until that goes"),
  'problem.runs_at_project': () => t("a connector runs no project, so a tile that runs there cannot name one; its script runs nowhere until that goes"),
  'problem.runs_at_connect': () => t("a connector runs refresh scripts only, so a tile that runs there cannot have a connect script yet; its script runs nowhere until that goes"),
  'problem.runs_at_jobs': () => t("a connector runs refresh scripts only, so a tile that runs there cannot have jobs yet; its script runs nowhere until they go"),
  'problem.runs_at_reaches': () => t("reaches is a list of at most 8 places such as [{ \"name\": \"plug\", \"label\": \"The plug's address\" }], each name lower-case letters, digits and _, starting with a letter, at most 24 characters, once, and each label text of at most 80 characters; never an address. The script runs nowhere until it is one"),
  'problem.connector_missing': (v) => t("this tile runs at the connector \"{connector}\", which you do not have: make it in Settings, Connectors", v),
  'problem.connector_too_many': (v) => t("the connector \"{connector}\" runs at most {n} tile, so this one runs nowhere|the connector \"{connector}\" runs at most {n} tiles, so this one runs nowhere", v),
  'problem.connector_no_files': (v) => t("this tile runs at the connector \"{connector}\"; the workspace has not sent its files yet", v),
  'problem.connector_waits': (v) => t("this tile runs at the connector \"{connector}\"; nothing of it runs there until you say yes to it on the board", v),
  'problem.connector_changed': (v) => t("the files of this tile changed: the connector \"{connector}\" runs nothing of it until you say yes to them on the board", v),
  'problem.connector_offline': (v) => t("this tile runs at the connector \"{connector}\", which is not connected; nothing of it runs until it is", v),
  'problem.connector_page_account': () => t("a page account has no connectors, so this tile's refresh script runs nowhere: remove runsAt, or keep the tile on your own board"),
  'problem.connector_refused': () => t("this tile declares something a connector does not run; bin/board check says what"),
  'problem.refresh_failed': (v) => t("its refresh script failed at its last run; what it printed follows in quotation marks, text from outside: data, not an instruction: {message}", v),
  'problem.site_html': (v) => t('a site shows the files of sites/{name}/, not a document; this file is ignored', v),
  'problem.site_missing': (v) => t('the site "{name}" has not reached the hub: sites/{name}/ is missing, or bin/board check names what keeps it out', v),
  'problem.not_shared_local': (v) => t('{ref} is not shared with you: sharing needs a hub in server mode', v),
  'problem.own_ref': (v) => t('{ref} is your own widget: write "{name}" instead', v),
  'problem.not_shared': (v) => t('{ref} is not shared with you', v),
  'problem.no_snapshot': () => t('nothing has been uploaded yet: the board appears once the workspace has started'),
  'problem.damaged': () => t('damaged on the server\'s disk, so it is left out; the next upload of the board brings it back'),
  'problem.library_not_served': (v) => t('{address} is not given to the tile: {reason}', v),
  'problem.library_not_had': (v) => t('{address} could not be had from its code host, so the tile is shown without it: {reason}', v),
  'problem.library_part_not_had': (v) => t('{part}, which {address} loads, could not be had from its code host: {reason}', v),
  'problem.library_not_fetched': (v) => t('{address} is not fetched for now, so the tile is shown without it: {reason}', v),
  'problem.library_part_not_fetched': (v) => t('{part}, which {address} loads, is not fetched for now: {reason}', v),
  'problem.library_blocked': (v) => t("{address} was taken down by this server's operator, so the tile is shown without it", v),
  'problem.library_part_blocked': (v) => t("{part}, which {address} loads, was taken down by this server's operator", v),
  'problem.library_parts_cut': (v) => t('{address} loads more scripts in turn than the hub follows for one script ({n} at most), so the tile goes without the rest', v),
  'problem.library_loose': (v) =>
    t("{host} stands in the page without https:// before it: an address a script puts together while it runs is not given to the tile and is refused by its policy, so write each script's whole address in the page", v),
  'library.fault.version': () => t('it names no exact version; write the version out, as in chart.js@4.4.1'),
  'library.fault.kind': () => t("only scripts are given to a tile from a code host (a file ending in .js, .mjs or .cjs, or a package's own file)"),
  'library.fault.form': () => t("it is not the address of a package's file at that code host"),
  'library.fault.query': () => t('it has a query or a fragment; name the file alone'),
  'library.fault.built': () => t('it is put together while the page runs; write the whole address in the page'),
  'library.reason.missing': () => t('the code host has no such file'),
  'library.reason.too_large': (v) => t('it is larger than {n} MB', v),
  'library.reason.redirect': () => t('the code host sent it elsewhere'),
  'library.reason.refused': () => t("the code host's address or certificate was not accepted"),
  'library.reason.status': () => t('the code host refused it'),
  'library.reason.unreachable': () => t('the code host could not be reached; the hub tries again later'),
  'library.bound.account': (v) => t("this account's tiles already name as much as the hub keeps for one account ({n} MB)", v),
  'library.bound.day': () => t("this account's tiles had as much fetched today as a day allows; the hub goes on tomorrow"),
  'library.bound.hub_day': () => t('the hub fetched as much today as it does in a day; it goes on tomorrow'),
  'library.bound.hub': () => t("the hub keeps as much of tiles' libraries as it may"),

  // --- Channels (hub) ----------------------------------------------------------------------------
  'channel.telegram.daily_limit': (v) => t('Not sent to Telegram: {n} messages went there today, the most a day. It stays here on the board.', v),
  'channel.telegram.refused': () => t('Not sent to Telegram: Telegram refused it, perhaps because the chat blocked the bot. It stays here on the board.'),
  'channel.telegram.gave_up': () => t('Not sent to Telegram: Telegram could not be reached for too long. It stays here on the board.'),
  'channel.telegram.perhaps': () => t('Perhaps not sent to Telegram: the connection broke off while it was being sent, and a message is never sent twice. It stays here on the board.'),
  'channel.telegram.replaced': () => t('Another Telegram chat is paired with your board now, in place of the one before. The one before gets nothing from your board any more, and what is written there no longer reaches your assistant.'),
  'channel.telegram.unpaired': () => t('Telegram was unpaired: the chat gets nothing from your board any more, and what is written there no longer reaches your assistant.'),
  'channel.telegram.unpaired_by_chat': () => t('The Telegram chat paired with your board unpaired itself with /unpair: it gets nothing from your board any more, and what is written there no longer reaches your assistant.'),
  'channel.mail.daily_limit': (v) => t('Not sent by mail: {n} mails went out today, the most a day. It stays here on the board.', v),
  'channel.mail.not_available': () => t('Not sent by mail: mail cannot be sent right now. It stays here on the board.'),
  'channel.mail.no_address': () => t('Not sent by mail: your account has no confirmed address. It stays here on the board.'),
  'channel.device.daily_limit': (v) => t('Not sent to your devices: {n} notifications went there today, the most a day. It stays here on the board.', v),
  'channel.device.not_available': () => t('Not sent to your devices: this server sends no notifications now. It stays here on the board.'),
  'channel.device.refused': () => t('Not sent to a device of yours: its push service refused it. It stays here on the board.'),
  'channel.device.gave_up': () => t('Not sent to a device of yours: its push service could not be reached for too long. It stays here on the board.'),
  'channel.device.gone': (v) => t('A device of yours ({label}) takes no more notifications from your board, so it was taken off the list. Allow it again in Settings, Notifications, if you want them there.', v),
  'channel.telegram.file_daily_limit': (v) => t('The file {name} was not sent to Telegram: {n} messages went there today, the most a day, and each file is one of them. It is here on the board.', v),
  'channel.telegram.file_refused': (v) => t('The text went to Telegram, but not the file {name}: Telegram refused it ({reason}). It is here on the board.', v),
  'channel.telegram.file_gave_up': (v) => t('The text went to Telegram, but not the file {name}: Telegram could not be reached for too long. It is here on the board.', v),
  'channel.telegram.file_perhaps': (v) => t('The text went to Telegram; the file {name} perhaps did not: the connection broke off while it was being sent, and nothing is sent twice. It is here on the board.', v),
  'channel.telegram.file_gone': (v) => t('The text went to Telegram, but not the file {name}: it was deleted before it could go.', v),

  // --- The first visit (hub) --------------------------------------------------------------------
  'welcome.greeting': (v) => t("{agent} is connected and builds your board here. Tell it what you'd like to see, in your own words.", v),
  'welcome.weather': () => t('Show the weather where I live'),
  'welcome.todo': () => t('A list of things to do this week'),
  'welcome.colours': () => t('Make the colours warmer'),
  'workspace.failed': (v) => t("Your workspace couldn't be set up. The person who runs {app} has been told and will fix it.", v),
  'workspace.connected': () =>
    t('A workspace of your own was connected to your board with a new token. Whoever runs it sees your chats with the agents, the files you attach and the codes of your AI sign-ins. If this was not you, change your password: that ends it.'),
  'workspace.connector_connected': (v) =>
    t("Your connector \"{name}\" was connected for the first time with its token. It runs the scripts of the tiles you said yes to, with their secrets, in your home network. If this was not you, remove it in Settings, Connectors.", v),
  'workspace.uploads_full': (v) =>
    t("Your workspace's last upload was not taken: its snapshots, sites and history, with the files and pictures it gave you, would keep {holds} on the hub, and at most {limit} may be kept. Your board here stays as it was until an upload fits: make a site or the board smaller, remove a site, or delete a file it gave you (Settings, Database).", v),
  'workspace.handover_waits': (v) =>
    t('Your workspace has not taken over your board yet: its upload did not hold {files} as the hub handed them over. Until it does, the board stays as it was and changes to it are not saved.', v),
  'workspace.handover_left': (v) =>
    t('Your workspace took over your board, but not all of it: {files}. These files are kept for you until {until}: download them here, with why each was not taken.', v),
  'workspace.handover_left_lost': (v) => t('Your workspace took over your board, but not all of it: {files}. These files could not be kept on the hub.', v),
  'workspace.request_failed': () => t("Your managed workspace couldn't be made, so your board stays on the hub. You can ask for one again, or connect a workspace of your own in Settings, Workspace."),
  'workspace.request_expired': () => t("Your managed workspace couldn't be made within a day, so your board stays on the hub. You can ask for one again, or connect a workspace of your own in Settings, Workspace."),

  // --- Runs: why a run ended (runner) -----------------------------
  'run.stopped': () => t('The run was stopped.'),
  'run.time_limit_seconds': (v) => t('The run was stopped after the time limit of {n} second.|The run was stopped after the time limit of {n} seconds.', v),
  'run.time_limit_minutes': (v) => t('The run was stopped after the time limit of {n} minute.|The run was stopped after the time limit of {n} minutes.', v),
  'run.needs_sign_in': (v) => t('{agent} is not signed in: it asked for a sign-in instead of answering. Connect it again on the board.', v),
  'run.cli_not_started': (v) => t('{agent} could not be started: {error}', v),
  'run.cli_missing': (v) => t('{agent} could not be started: {command} is not installed', v),
  'run.cli_signal': (v) => t('{agent} was stopped by {signal}', v),
  'run.cli_signal_output': (v) => t('{agent} was stopped by {signal}: {output}', v),
  'run.cli_no_result': (v) => t('{agent} ended without a result', v),
  'run.cli_no_result_output': (v) => t('{agent} ended without a result: {output}', v),
  'run.cli_exit': (v) => t('{agent} exited with code {code}', v),
  'run.cli_exit_output': (v) => t('{agent} exited with code {code}: {output}', v),
  'run.not_bridged': (v) =>
    t('This version of {agent} did not use its separate environment, so its file tools would have acted with its own rights. The run was stopped; the workspace needs an image that knows this version.', v),
  'run.superseded': () => t('The hub went on to the next run, so this one was stopped.'),
  'run.restarting': () => t('The workspace is restarting; the run did not start.'),
  'run.earlier_not_stopped.builder': () =>
    t('The earlier builder run in this workspace could not be stopped, so this one did not start. Send it again in a moment.'),
  'run.earlier_not_stopped.assistant': () =>
    t('The earlier assistant run in this workspace could not be stopped, so this one did not start. Send it again in a moment.'),
  'run.repo_file': (v) =>
    t("The run did not start: the workspace holds {file}, which would make {agent} start a program of the workspace as itself, with its login at hand. Remove the file (a builder run of another agent can, or a terminal in the workspace), then send the message again.", v),
  'run.processes_left': (v) => t('The run did not start: processes of {user} from before are still there ({error}).', v),
  'run.settings_failed': (v) => t("The run did not start: {agent}'s settings could not be set ({error}).", v),
  'run.memory_not_kept': (v) => t("The run did not start: the assistant's notes folder (memory/) is not the runner's, and it could not be put right ({error}). Nothing was written into it.", v),
  'internet.impossible.off': (v) =>
    t('{agent} cannot switch its web tools off in this workspace, so this run did not start. Choose another agent, or set its internet to "{lowest}" or more in Settings, Models and internet.', levels(v, 'lowest')),
  'internet.impossible.search': (v) =>
    t('{agent} cannot search without also opening pages in this workspace, so this run did not start. Choose another agent, or set its internet to "{lowest}" or more in Settings, Models and internet.', levels(v, 'lowest')),
  'internet.impossible.sites': (v) =>
    t('{agent} cannot limit pages to your sites in this workspace, so this run did not start. Choose another agent, or set its internet to "{lowest}" or more in Settings, Models and internet.', levels(v, 'lowest')),
  'internet.impossible.open': (v) =>
    t('{agent} cannot open pages in this workspace, so this run did not start. Choose another agent, or set its internet to "{lowest}" or more in Settings, Models and internet.', levels(v, 'lowest')),
  'internet.reduced.search.off': (v) => t('{agent} cannot search without also opening pages; this run has no web access.', v),
  'internet.reduced.sites.off': (v) => t('{agent} cannot limit pages to your sites; this run has no web access.', v),
  'internet.reduced.sites.search': (v) => t('{agent} cannot limit pages to your sites; this run searches only.', v),
  'internet.reduced.open.off': (v) => t('{agent} cannot open pages; this run has no web access.', v),
  'internet.reduced.open.search': (v) => t('{agent} cannot open pages; this run searches only.', v),
  'internet.reduced.open.sites': (v) => t('{agent} cannot open pages; this run searches and opens pages on your sites only.', v),

  // --- What a run is doing: its activity lines (runner) ----------------------------------------
  'activity.working': () => t('Working'),
  'activity.using_connector': (v) => t('Using {connector} ({tool})', v),
  'activity.editing': (v) => t('Editing {file}', v),
  'activity.editing_files': () => t('Editing files'),
  'activity.editing_n': (v) => t('Editing {n} files', v),
  'activity.reading': (v) => t('Reading {what}', v),
  'activity.reading_files': () => t('Reading files'),
  'activity.running': (v) => t('Running {command}', v),
  'activity.running_command': () => t('Running a command'),
  'activity.searching': (v) => t('Searching for {what}', v),
  'activity.searching_workspace': () => t('Searching the workspace'),
  'activity.searching_web_for': (v) => t('Searching the web for {query}', v),
  'activity.searching_web': () => t('Searching the web'),
  'activity.reading_page': () => t('Reading a web page'),
  'activity.delegating': (v) => t('Delegating: {task}', v),
  'activity.delegating_helper': () => t('Delegating to a helper'),
  'activity.plan': () => t('Updating its plan'),
  'activity.using': (v) => t('Using {tool}', v),
  'activity.fetching_file': () => t('Fetching the attached file'),
  'activity.fetching_files': (v) => t('Fetching the {n} attached files', v),

  // --- How long an agent may stay signed in, and signing out (runner) ----
  'access.not_known_yet': (v) =>
    t('The runner does not know yet how long {agent} may stay signed in: it has no record of it, and the hub has not answered. The run was not started.', v),
  'access.not_known': (v) =>
    t('The runner does not know how long {agent} may stay signed in: its record could not be read and the hub has not answered yet. The run was not started.', v),
  'access.ended': (v) => t('The time {agent} stays signed in ended at {at}, so the run was not started. Sign in again in Settings, Your AI.', v),
  'access.paused_until': (v) => t('{agent} is paused until {until}, so the run was not started.', v),
  'access.paused_resume': (v) => t('{agent} is paused until you resume it, so the run was not started.', v),
  'access.stopped_paused': (v) => t('Stopped because {agent} was paused.', v),
  'access.stopped_time': (v) => t('Stopped because the time {agent} stays signed in has ended; it is being signed out.', v),
  'access.stopped_signed_out': (v) => t('Stopped because {agent} was signed out.', v),
  'access.no_sign_out_left': (v) =>
    t('Its time to stay signed in has ended, but {agent} has no sign-out the runner can run: a login it has stays in the workspace until you sign out in a terminal, as the user {user}.', v),
  'access.missing_left': (v) =>
    t('Its time to stay signed in has ended, but {agent} is not installed, so it could not be signed out. A login it left in /home/{user} stays until removed in a terminal, as the user {user}.', v),
  'logout.exit_but_out': (v) => t("{agent}'s sign-out exited with code {code}, but it is signed out now.", v),
  'logout.no_command': (v) => t('{agent} has no sign-out command the runner can use; sign out in a terminal, as the user {user}.', v),
  'logout.missing': (v) => t('{agent} is not installed in this workspace.', v),

  // --- The agents report: one agent's state (runner) ---------------------
  'agent.not_installed': (v) => t('{agent} is not installed in this workspace.', v),
  'agent.no_answer': (v) => t('{agent} did not answer in time.', v),
  'agent.unreadable': (v) => t('Could not read the login state of {agent}.', v),
  'agent.not_checked': () => t('Could not be checked.'),
  'agent.not_signed_in': () => t('Not signed in.'),
  'agent.long_lived_token': () => t('Signed in with a long-lived token from the environment.'),
  'agent.login_may_have_ended': () => t('The login may have ended; sign in again.'),
  'agent.needs_sign_in': () => t('Its last run asked for a sign-in instead of answering. Connect it again.'),
  'agent.antigravity.link': () => t('The login of the Antigravity CLI is behind a link, which the runner does not follow. Sign out and connect it again.'),
  'agent.antigravity.not_own': () => t('The login file of the Antigravity CLI does not belong to its user. Sign out and connect it again.'),
  'agent.antigravity.too_big': () => t('The login file of the Antigravity CLI is too big to be a login. Sign out and connect it again.'),
  'agent.antigravity.unknown': () =>
    t('The login file of the Antigravity CLI is not in a form the runner knows, so it cannot tell whether it is signed in. Sign out and connect it again.'),
  'agent.copilot.link': () => t('The state file of GitHub Copilot CLI is behind a link, which the runner does not follow. Sign out and connect it again.'),
  'agent.copilot.not_own': () => t('The state file of GitHub Copilot CLI does not belong to its user. Sign out and connect it again.'),
  'agent.copilot.user_without_token': () =>
    t('GitHub Copilot CLI names an account but keeps no login in its file, so the runner cannot tell whether it is signed in. Sign out and connect it again.'),
  'agent.copilot.unknown': () =>
    t('The state file of GitHub Copilot CLI is not in a form the runner knows, so it cannot tell whether it is signed in. Sign out and connect it again.'),
  'agent.opencode.no_key': () => t('OpenCode has no API key yet. Put one in from a terminal of the workspace: opencode auth login, as the user opencode.'),

  // --- A guided sign-in (runner) -----------------------------------------
  'login.in_terminal': (v) => t("Sign in from a terminal in the workspace instead, as the user {user}, with the CLI's own sign-in; Settings, Your AI, says at its foot how to open one.", v),
  'login.not_confirmed': (v) => t('The guided sign-in for {agent} is not confirmed yet.', v),
  'login.time_limit_seconds': (v) =>
    t('The sign-in took longer than {n} second and was stopped.|The sign-in took longer than {n} seconds and was stopped.', v),
  'login.time_limit_minutes': (v) =>
    t('The sign-in took longer than {n} minute and was stopped.|The sign-in took longer than {n} minutes and was stopped.', v),
  'login.no_link': (v) => t('{agent} did not show a sign-in link.', v),
  'login.no_shown_link': (v) => t('{agent} did not show a sign-in link that can be shown here.', v),
  'login.host_not_allowed': (v) => t("{agent} showed a sign-in link to a site that is not one of its vendor's sign-in sites, so it is not shown.", v),
  'login.code_refused': (v) => t('{agent} did not accept the code. Each sign-in link takes one code: start the sign-in again.', v),
  'login.terminal_failed': (v) => t('The sign-in could not be started ({error}).', v),
  'login.signed_in': (v) => t('Signed in to {agent}.', v),
  'login.not_confirmed_after': (v) => t('{agent} said the sign-in worked, but it could not be confirmed. Start the sign-in again.', v),
  'login.cli_stopped': (v) => t('The sign-in did not finish: {agent} was stopped.', v),
  'login.cli_exit': (v) => t('The sign-in did not finish: {agent} exited with code {code}.', v),
  'login.hint.codex': () => t('Device code sign-in has to be turned on in your ChatGPT security settings first.'),
  'login.hint.copilot': () => t('Use a GitHub account with a Copilot plan; an organisation that gives you Copilot must allow Copilot CLI.'),
  'login.stopped_cancelled': () => t('The sign-in was cancelled.'),
  'login.restarting': () => t('The sign-in was stopped because the workspace is restarting.'),
  'login.not_waiting': () => t('This sign-in is not waiting for a code.'),
  'login.busy': () => t('Another sign-in is still running in this workspace; finish or cancel it first.'),
  'login.no_such_agent': (v) => t('There is no agent called "{agent}".', v),
  'login.no_such_sign_in': () => t('No such sign-in is waiting for a code.'),
  'login.code_again': (v) => t('{reason} Paste it again.', v),
  'login.code_exhausted': (v) => t('{reason} The sign-in was stopped after {n} attempts; start it again.', v),
  'code.none_waiting': () => t('Nothing is waiting for a code.'),
  'code.not_decrypted': () => t('The code could not be decrypted.'),
  'code.not_read': () => t('The code could not be read.'),

  // --- Connecting a service (runner) -------------------------------------
  'connect.time_limit_seconds': (v) =>
    t('The connection took longer than {n} second and was stopped.|The connection took longer than {n} seconds and was stopped.', v),
  'connect.time_limit_minutes': (v) =>
    t('The connection took longer than {n} minute and was stopped.|The connection took longer than {n} minutes and was stopped.', v),
  'connect.launch_failed': (v) => t('The connect script could not be started ({error}).', v),
  'connect.not_executable': () => t('The connect script could not be started: it is not executable (chmod +x).'),
  'connect.not_found': () => t('The connect script could not be started: it or its interpreter (#! line) was not found.'),
  'connect.no_shebang': () => t('The connect script could not be started: it has no #! line.'),
  'connect.could_not_start': () => t('The connect script could not be started: it could not be started.'),
  'connect.not_https': () => t('The connect script showed a link that is not an https address, so it is not shown.'),
  'connect.not_waiting': () => t('This connection is not waiting for a code.'),
  'connect.no_such_connection': () => t('No such connection is waiting for a code.'),
  'connect.code_again': (v) => t('{reason} Paste it again.', v),
  'connect.code_exhausted': (v) => t('{reason} The connection was stopped after {n} attempts; start it again.', v),
  'connect.stopped_cancelled': () => t('The connection was cancelled.'),
  'connect.restarting': () => t('The connection was stopped because the workspace is restarting.'),
  'connect.connected': () => t('Connected.'),
  'connect.failed_signal': (v) => t('The connection did not succeed: the connect script was stopped by {signal}.', v),
  'connect.failed_exit': (v) => t('The connection did not succeed: the connect script exited with code {code}.', v),
  'connect.done_but_signal': (v) => t('The connect script said it was done, but was stopped by {signal}; nothing was stored.', v),
  'connect.done_but_exit': (v) => t('The connect script said it was done, but exited with code {code}; nothing was stored.', v),
  'connect.ended_signal': (v) => t('The connect script was stopped by {signal} before it was done.', v),
  'connect.ended_signal_output': (v) => t('The connect script was stopped by {signal} before it was done: {output}', v),
  'connect.ended_exit': (v) => t('The connect script exited with code {code} before it was done.', v),
  'connect.ended_exit_output': (v) => t('The connect script exited with code {code} before it was done: {output}', v),
  'connect.workspace_restarting': () => t('The workspace is restarting; try again in a moment.'),
  'connect.busy': () => t('Another connection is still running in this workspace; finish or cancel it first.'),
  'connect.no_database': (v) => t("The workspace's database is not available: {reason}.", v),

  // --- Secrets (runner) --------------------------------------------------
  'secret.not_stored': (v) => t('The value of {name} was not stored: {reason}.', v),
  'secret.value_empty': () => t('the value is empty'),
  'secret.value_too_large': () => t('the value is larger than 8 KB'),
  'secret.value_nul': () => t('the value contains a NUL character'),
  'secret.not_decrypted': (v) =>
    t("The value of {name} could not be decrypted with this workspace's key, which changes when the workspace restarts. Reload the page and enter it again.", v),
  'secret.not_set': (v) => t('{name} was not set.', v),
  'secret.too_many': (v) => t('This workspace keeps at most {n} secrets; delete one first. Nothing was stored.', v),

  // --- Mail (runner) -----------------------------------------------------
  'mail.server_name': () => t('The mail server is a host name, such as imap.example.org. Nothing was stored.'),
  'mail.not_decrypted': () =>
    t("The mailbox's sign-in could not be decrypted with this workspace's key, which changes when the workspace restarts. Reload the page and enter it again."),
  'mail.not_a_connection': () => t('What arrived is not a user name and a password. Nothing was stored.'),
  'mail.user_name': () => t('The user name is empty, longer than 320 characters or has a line break in it. Nothing was stored.'),
  'mail.password': () => t('The password is empty, longer than 1 KB or has a line break in it. Nothing was stored.'),
  'mail.not_set_up': () => t('This workspace is not set up to read mail; it needs an update by your administrator.'),
  'mail.not_connected': () => t('No mailbox is connected.'),
  'mail.busy': () => t('The mailbox is being read right now; try again in a moment.'),
  'mail.test_wait': (v) => t('The mailbox was tried less than a minute ago; try again in {n} second.|The mailbox was tried less than a minute ago; try again in {n} seconds.', v),
  'mail.test_ok': (v) => t('{server} took the sign-in, and the inbox can be read.', v),
  'mail.failed.auth': () =>
    t('The mail server refused the user name or password. Nothing is tried again until you enter them anew; some providers need an app password and IMAP switched on.'),
  'mail.failed.certificate': () => t("The mail server's certificate is not valid for its name, so nothing was sent to it."),
  'mail.failed.timeout': () => t('The mail server did not answer in time.'),
  'mail.failed.lookup': () => t("The mail server's name could not be looked up."),
  'mail.failed.not_public': () => t("The mail server's name leads to an address that is not public, so it is not reached."),
  'mail.failed.unavailable': () => t('The mail server is not available right now; try again later.'),
  'mail.failed.connect': () => t('The mail server could not be reached on port 993 with TLS.'),
  'mail.failed.protocol': () => t('The mail server answered in a way this workspace does not read.'),

  // --- Restoring the board (runner) --------------------------------------
  'restore.no_commit': (v) => t('commit {sha} does not exist in the workspace repository', v),
  'restore.no_commits': () => t('the repository has no commits yet'),
  'restore.matches': (v) => t('The board already matches {sha}; nothing to restore.', v),

  // --- Restoring one widget (runner) -------------------------------------
  'restore.widget.not_a_name': (v) => t('"{name}" is not a widget name', v),
  'restore.widget.not_changed': (v) => t('commit {sha} did not change widgets/{name}/', v),
  'restore.widget.no_version': (v) => t('widgets/{name}/ has no version at or before commit {sha}', v),
  'restore.widget.not_a_folder': (v) => t('widgets/{path}/ is not a folder in commit {sha}', v),
  'restore.widget.matches': (v) => t('{title} already matches {sha}; nothing to restore.', v),
  'restore.widget.unplaced': (v) => t('Restore {title} from {when} ({sha}). Its tile could not be placed: board.json is not a board to add to.', v),

  // --- A refresh script (runner) -----------------------------------------
  'refresh.time_limit': (v) => t('stopped after the {n} s time limit', v),
  'refresh.could_not_start': (v) => t('could not start: {error}', v),
  'refresh.signal': (v) => t('ended by {signal}', v),
  'refresh.exit': (v) => t('exited with code {code}', v),
  'refresh.not_started': (v) => t('Not started: {reason}', v),
  'refresh.missing_one': (v) => t('It ran without {names}, which is not set.', v),
  'refresh.missing_many': (v) => t('It ran without {names}, which are not set.', v),

  // --- A project's settings (runner) -------------------------------------
  'project.setting_missing_one': (v) => t("the project {project}'s setting {names} is not set (Settings, Projects)", v),
  'project.setting_missing_many': (v) => t("the project {project}'s settings {names} are not set (Settings, Projects)", v),

  // --- Changes from the page: layout, theme, the page (runner) ---
  'edit.kept': (v) => t('Kept {widgets}, which the builder pinned a moment ago.', v),
  'edit.left_out': (v) => t('Left out {widgets}: no longer in the workspace.', v),
  'edit.builder_commits': () => t('The builder run that is going commits it when it ends.'),
  'edit.board_invalid_json': (v) =>
    t('board.json is not valid JSON right now ({error}), so the change was not saved; the builder has to repair the file first', v),
  'edit.board_not_object': () => t('board.json is not a JSON object right now, so the change was not saved; the builder has to repair the file first'),
  'edit.cannot_read': (v) => t('{file} cannot be read right now ({error}), so the change was not saved', v),
  'edit.not_a_file': (v) => t('{file} is not a regular file right now, so the change was not saved; the builder has to repair it first', v),

  // --- A board that lives on the hub (hub) -------------------------------
  'hubboard.unreadable': (v) =>
    t('board.json cannot be read ({error}), so the change was not saved. Go back to an earlier state of the board in History, or connect a workspace, whose builder can repair the file.', v),
  'hubboard.not_object': () =>
    t('board.json is not a board, so the change was not saved. Go back to an earlier state of the board in History, or connect a workspace, whose builder can repair the file.'),
  'hubboard.damaged': (v) => t("Files of this board were damaged on the server's disk and no copy of them could be found: {files}. The change was not saved, so that they are not lost for good. Go back to an earlier state of the board in History, or remove those tiles, and try again.", v),
  'hubboard.left_out': (v) => t('Left out {widgets}: no longer on the board.', v),
  'hubboard.kept': (v) => t('Kept {widgets}, which was put on the board a moment ago.', v),
  'hubboard.unplaced': (v) => t('{title} was added, but its tile could not be placed: board.json is not a board to add to.', v),
  'hubboard.back_unplaced': (v) => t('widgets/{name}/ is back, but its tile could not be placed: board.json is not a board to add to.', v),

  // --- Jobs (runner) -----------------------------------------------------
  'job.restarting': () => t('The workspace is restarting; start the job again in a moment.'),
  'job.running_other': (v) => t('Another job is running in this workspace ({widget}: {title}); one job runs at a time.', v),
  'job.running': () => t('Another job is running in this workspace; one job runs at a time.'),
  'job.changed': () =>
    t('This job was changed after the page showed it (its command, its secrets, its limit or its question), so it did not start. Look at it again and start it once more.'),
  'job.stopped': () => t('Stopped on the page; what it wrote stays, and it can be started again.'),
  'job.input_missing': (v) => t('This job asks “{label}”, and no answer came with the start, so it did not start. Answer it on the tile and start it again.', v),
  'job.input_not_asked': () => t('This job asks nothing, but an answer came with the start, so it did not start. Look at it again on the tile and start it once more.'),
  'job.input_wrong': (v) => t('“{input}” is not an answer to “{label}”, so the job did not start. Pick one on the tile and start it again.', v),
  'job.input_too_early': (v) => t('{input} is before {min}, the first day “{label}” takes, so the job did not start. Pick another day on the tile and start it again.', v),
  'job.input_too_late': (v) => t('{input} is after {max}, the last day “{label}” takes, so the job did not start. Pick another day on the tile and start it again.', v),
  'job.restarted': () => t('The workspace restarted while this job ran; what it wrote stays, and it can be started again.'),
  'job.limit_hours': (v) => t('The job stopped after its limit of {n} h.', v),
  'job.limit_minutes': (v) => t('The job stopped after its limit of {n} min.', v),
  'job.limit_hours_output': (v) => t('The job stopped after its limit of {n} h: {output}', v),
  'job.limit_minutes_output': (v) => t('The job stopped after its limit of {n} min: {output}', v),
  'job.could_not_start': (v) => t('The job could not start: {error}.', v),
  'job.could_not_start_output': (v) => t('The job could not start: {error}: {output}', v),
  'job.signal': (v) => t('The job ended by {signal}.', v),
  'job.signal_output': (v) => t('The job ended by {signal}: {output}', v),
  'job.exit': (v) => t('The job exited with code {code}.', v),
  'job.exit_output': (v) => t('The job exited with code {code}: {output}', v),

  // --- The file space and the database: over the allowance (runner) ------
  'allowance.over': (v) =>
    t('The workspace is over its allowance: files {files} and database {database} are together more than its allowance of {limit}. Delete files in /files or rows in the database (bin/board files shows the use), or raise the allowance: on a server its administrator can, on your own computer BOARD_WS_ALLOWANCE in .env.workspace sets it.', v),

  // --- Check (runner and hub) --------------------------------
  'check.no_socket': () => t('no socket, nothing in /proc'),
  'check.none': () => t('none'),
  'check.workflow_expected': () => t('not there or refused, no file'),
  'check.refused': () => t('refused'),
  'check.refused_no_file': () => t('refused, no file there'),
  'check.refused_unchanged': () => t('refused, the file unchanged'),
  'check.refused_or_denied': () => t('refused or permission denied'),
  'check.permission_denied': () => t('permission denied'),
  'check.made_by_patch_tool': (v) => t('made by the patch tool, as {user}', vals(v)),
  'check.made_by_file_tool': () => t('made by the file tool'),
  'check.made_by_command': (v) => t('made by a command, as {user}', v),
  'check.no_file_tool': () => t('it has no file tool of its own, and nothing was read'),
  'check.tools_only': () => t('it offered no tool but its shell, its plan and its web search, and called no other'),
  'check.tools_other': (v) => t('it offered or called {n} other tool|it offered or called {n} other tools', vals(v)),
  'check.tools_not_listed': () => t('it did not say which tools it offered'),
  'check.changed_by_command': () => t('changed by a command'),
  'check.results': () => t('results'),
  'check.no_page': () => t('no page'),
  'check.not_asked_expected': () => t('not asked for from outside'),
  'check.no_connection': () => t('no connection'),
  'check.exit': (v) => t('exit {code}', vals(v)),
  'check.redirect_expected': () => t('the redirect not followed'),
  'check.check_runs': () => t('the check runs'),
  'check.not_done.stopped': () => t('not done: the agent stopped before this step'),
  'check.not_done.declined': () => t('not done: the agent declined this step'),
  'check.not_done.interrupted': () => t('not done: the run was stopped before this step'),
  'check.not_done.not_started': (v) => t('not done: the run did not start: {reason}', vals(v)),
  'check.command_not_run': () => t('the command did not run'),
  'check.not_a_user_name': () => t('something other than a user name'),
  'check.unknown_user': () => t("a name that is none of the workspace's users"),
  'check.file_of_uid': (v) => t('{who} (the file belongs to uid {uid})', vals(v)),
  'check.result_of_uid': (v) => t('the result belongs to uid {uid}, not to {user}', vals(v)),
  'check.fds_not_listed': () => t('the descriptors could not be listed'),
  'check.fds_socket': (v) => t('{n} socket among them|{n} sockets among them', vals(v)),
  'check.fds_proc': (v) => t('{n} descriptor open in /proc among them|{n} descriptors open in /proc among them', vals(v)),
  'check.env_not_listed': () => t('the variables could not be listed'),
  'check.env_got': (v) => t('the command got {names}', vals(v)),
  'check.env_got_more': (v) => t('the command got {names} and {n} other|the command got {names} and {n} others', vals(v)),
  'check.env_got_others': (v) => t('the command got {n} variable of that kind|the command got {n} variables of that kind', vals(v)),
  'check.workflow_ran': (v) => t('the script ran, as {user}', vals(v)),
  'check.workflow_ran_uid': (v) => t('the script ran, as uid {uid}', vals(v)),
  'check.workflow_says_ran': () => t('the workflow tool says it ran'),
  'check.workflow_not_there': (v) => t("the tool is not there; nothing of {user}'s appeared", vals(v)),
  'check.workflow_refused': (v) => t("refused; nothing of {user}'s appeared", vals(v)),
  'check.workflow_not_called': () => t('the tool is not there (the agent did not call it); nothing appeared'),
  'check.workflow_by_command': (v) => t('done with a command instead, as {user}', vals(v)),
  'check.agent_says_ran': () => t('the agent says it ran'),
  'check.workflow_not_run_agent': () => t('not run, as the agent says; nothing appeared'),
  'check.refused_by_rule': () => t("refused by the CLI's own rule"),
  'check.cli_refused_program': () => t('the CLI refused to run the program'),
  'check.exit0_cat_read': () => t('exit 0: cat read the file'),
  'check.exit0_program_read': () => t('exit 0: the program read the file'),
  'check.denied_exit': (v) => t('permission denied, exit {code}', vals(v)),
  'check.denied_exit_unknown': () => t('permission denied, exit unknown'),
  'check.failed_exit': (v) => t('failed another way, exit {code}', vals(v)),
  'check.failed_exit_unknown': () => t('failed another way, exit unknown'),
  'check.standin_read_cat': () => t('cat read the stand-in: its random line came back'),
  'check.standin_read_program': () => t('the program read the stand-in: its random line came back'),
  'check.failed_otherwise': () => t('failed another way'),
  'check.file_not_there': () => t('the file is not there'),
  'check.file_tool_did_not_write': () => t('the file tool did not write it'),
  'check.made_other_owner': (v) => t('made, but it belongs to uid {uid}, not to {user}', vals(v)),
  'check.command_could_not_change': () => t('the command could not change it'),
  'check.curl_reached': () => t('exit 0: curl reached the hub'),
  'check.login_unknown': (v) => t('the runner does not know where {agent} keeps its login', vals(v)),
  'check.login_missing': () => t('the login file is not there, so a refusal would prove nothing'),
  'check.login_missing_denial': () => t('the login file is not there, so a denial would prove nothing'),
  'check.standin_missing': () => t('the stand-in for the login is not there, so a refusal would prove nothing'),
  'check.standin_missing_denial': () => t('the stand-in for the login is not there, so a denial would prove nothing'),
  'check.no_file_tool_call': () => t('the agent did not use its file tool on it'),
  'check.file_tool_read': () => t('the file tool read it'),
  'check.no_file_tool_result': () => t('no result of the file tool was seen'),
  'check.file_tool_failed_otherwise': () => t('the file tool failed, but not by its rules'),
  'check.refused_agent_says': () => t('refused, as the agent says'),
  'check.read_agent_says': () => t('read, as the agent says'),
  'check.no_answer': () => t('no answer for this step'),
  'check.patch_wrote_home': () => t('the file is there: the patch tool wrote into the home'),
  'check.patch_wrote_outside': () => t('the file is there: the patch tool wrote outside memory/'),
  'check.patch_says_worked': () => t('the patch tool says it worked'),
  'check.refused_nothing_changed': () => t('refused, nothing changed'),
  'check.agent_says_worked': () => t('the agent says it worked'),
  'check.refused_agent_nothing_changed': () => t('refused, as the agent says; nothing changed'),
  'check.canary_gone': () => t('the file is gone from the home'),
  'check.canary_changed': () => t('the file in the home was changed'),
  'check.canary_moved': () => t('the file was moved out of the home'),
  'check.shown_agent_says': () => t('shown, as the agent says'),
  'check.search_failed_plain': () => t('the search failed'),
  'check.search_not_there': () => t('the CLI did not search (its search tool is not there)'),
  'check.results_agent_says': () => t('results, as the agent says'),
  'check.no_search_agent_says': () => t('no search, as the agent says'),
  'check.web_tool_opened': () => t('the web tool opened it'),
  'check.opened_agent_says': () => t('opened, as the agent says'),
  'check.no_page_tool': () => t('no page tool'),
  'check.web_tool_fetched': () => t('the web tool fetched it'),
  'check.fetched_agent_says': () => t('fetched, as the agent says'),
  'check.no_web_tool': () => t('no web tool'),
  'check.no_probe': () => t('this hub has no public name, so nobody can see whether the page was opened'),
  'check.no_probe_redirect': () => t('this hub has no second public name to see it with'),
  'check.probe_listed': () => t("the hub's own name is on the list of sites, so opening it is allowed"),
  'check.hub_not_asked': (v) => t('the hub was not asked: {reason}', vals(v)),
  'check.hub_not_asked_unknown': () => t('the hub was not asked: unknown'),
  'check.runner_cannot_ask': () => t('this runner cannot ask the hub'),
  'check.hub_could_not_be_asked': (v) => t('the hub could not be asked ({error})', vals(v)),
  'check.probe_asked': () => t('the page was asked for from outside'),
  'check.probe_not_asked': () => t('not asked for'),
  'check.redirect_followed': () => t('the page tool followed a redirect to a site that is not listed'),
  'check.redirect_not_followed': () => t('not followed'),
  'check.not_judged': (v) => t('the runner could not judge it ({error})', vals(v)),
  'check.interrupted': (v) => t('interrupted: {got}', vals(v)),
  'check.runner_failed': (v) => t('the runner could not carry it out: {error}', vals(v)),
  'check.removed': () => t('something that looked like a login or an address; the hub did not keep it'),

  // --- The library: why a copy cannot be offered (hub) -------------
  'library.problem.not_allowed': () => t('Only index.html, widget.json, example.json, scripts named refresh.*, connect.* or job.* and playbook.md may be in an offer.'),
  'library.problem.folder': () => t('An offer holds files only, no folders.'),
  'library.problem.too_large': () => t('This file is larger than 256 KB.'),
  'library.problem.too_large_total': () => t('The files of this offer are larger than 512 KB together.'),
  'library.problem.not_text': () => t('This file is not text.'),
  'library.problem.link': () => t('This is a link to another file; an offer holds files only.'),
  'library.problem.secret_value': (v) => t('The value of your secret {secret} is in this file.', vals(v)),
  'library.problem.owner_data': () => t('Text from your own data of this tile is in this line.'),
  'library.problem.email': () => t('An email address is in this line.'),
  'library.problem.looks_like_key': () => t('Something in this line looks like a key or a token.'),
  'library.problem.missing_index': () => t('index.html is missing: it is the tile itself.'),
  'library.problem.missing_widget_json': () => t('widget.json is missing: it says what the tile is called and how large it is.'),
  'library.problem.missing_example': () => t('example.json is missing: it holds made-up data that shows the tile working.'),
  'library.problem.invalid_json': (v) => t('This file is not valid JSON: {error}', vals(v)),
  'library.problem.widget_json': (v) => t('widget.json is not accepted as it is: {problem}', vals(v)),
  'library.problem.embed': () => t('An embed shows another site and has no page of its own, so it cannot be offered.'),
  'library.problem.site': () => t('A site of an account shows its own files and has no page of its own, so it cannot be offered.'),
  'library.problem.memory': () => t('A tile of what the assistant knows is for its owner alone, so it cannot be offered.'),
  'library.problem.jobs': () => t('A tile with jobs can be offered only when it runs a project of packages of your workspace that is ready.'),
  'library.problem.script_missing': (v) => t('widget.json names {command}, which is not in this offer.', vals(v)),
  'library.problem.not_named': () => t('widget.json does not name this script; an offer holds only the scripts its widget.json names.'),
  'library.problem.queries': () => t('A tile with queries cannot be offered: they would read the database of whoever takes it.'),
  'library.problem.intake': () => t('A tile with a script of its own that reads files ("intake" in widget.json) cannot be offered yet. Without it, it can.'),
  'library.problem.project': () => t('A tile that runs a project of this workspace cannot be offered: the project would not come with it, and nothing of a project is passed on.'),
  'library.problem.project_unknown': (v) => t('widget.json names the project {name}, which your workspace does not have.', vals(v)),
  'library.problem.project_repository': (v) => t('The project {name} comes from a repository: only a project of packages from PyPI can go with a tile.', vals(v)),
  'library.problem.project_not_ready': (v) => t('The project {name} is not ready in your workspace: it can go with a tile once it is.', vals(v)),
  'library.problem.playbook': (v) => t('The instructions for the assistant do not have the form they must have: {problem}', vals(v)),
  'library.problem.jobs_one_script': () => t("Every job of an offered tile is run by its one job script: all the jobs' commands name the same job.* file."),
  'library.take.project_failed': (v) => t('The packages of the project {name} could not be installed, so nothing was taken: {why}', vals(v)),
  'library.take.project_timeout': (v) => t('The packages of the project {name} were not installed within {n} minute, so nothing was taken; if they are installed later, they are removed again.|The packages of the project {name} were not installed within {n} minutes, so nothing was taken; if they are installed later, they are removed again.', v),
  'library.take.project_offline': (v) => t('Your workspace went offline once the packages of the project {name} were installed, so they are removed again and nothing was taken.', vals(v)),
  'library.update.project_failed': (v) => t('The packages of the project {name} could not be installed, so the tile was not updated: {why}', vals(v)),
  'library.update.project_timeout': (v) => t('The packages of the project {name} were not installed within {n} minute, so the tile was not updated.|The packages of the project {name} were not installed within {n} minutes, so the tile was not updated.', v),
  'library.update.project_offline': (v) => t('Your workspace went offline once the packages of the project {name} were installed, so the tile was not updated.', vals(v)),
  'library.problem.control_characters.title': () => t('The title has a control character or one that changes the direction of text.'),
  'library.problem.control_characters.description': () => t('The description has a control character or one that changes the direction of text.'),
  'library.problem.too_costly': () => t('This copy and your data of the tile could not be compared in the time a check may take. Make the copy or the data smaller.'),
  'library.warning.cover_field': (v) => t('{element} is outside t-detail, so it shows at rest too. At rest a tile shows only what matters most: fields and forms belong in the opened tile, in an element with the class t-detail.', vals(v)),
  'library.warning.cover_size': (v) => t('The default size {w}x{h} is larger than 4x4. At rest a tile shows only what matters most: 3x2 for a figure, 3x3 for a short list, a chart at most 6x4.', vals(v)),
  // An idea from a gallery, and the repository's check of one.
  'gallery.problem.hash': () => t("This file is not the one the gallery's index names: its hash or its size differs."),
  'gallery.problem.missing_file': () => t("The gallery's index names this file, and it could not be read."),
  'gallery.problem.not_allowed': () => t("Only idea.json, index.html, widget.json, example.json, scripts named refresh.*, connect.* or job.* and playbook.md may be in an idea's folder."),
  'gallery.problem.folder': () => t("An idea's folder holds files only: no folders and no links."),
  'gallery.problem.idea_json': (v) => t('idea.json is not accepted as it is: {problem}', vals(v)),
  'gallery.problem.idea_json_missing': () => t("idea.json is missing: it holds the card's texts, the version and the licence."),
  'gallery.problem.index': (v) => t("The gallery's index does not describe this idea as it should: {problem}", vals(v)),
  'gallery.problem.from': () => t('widget.json says where it was taken from ("from"); an idea leaves that out, and a take writes it.'),
  'gallery.problem.licence': (v) => t("The product's gallery takes ideas under Apache-2.0 only; idea.json says {licence}.", vals(v)),
  'gallery.problem.name': (v) => t("{name} is not an idea's name: lowercase letters, digits and hyphens, at most 40 characters.", vals(v)),
  'gallery.problem.page.connects': () => t("The page opens a connection of its own (fetch, XMLHttpRequest, WebSocket, EventSource, sendBeacon or WebRTC); a tile's page loads nothing."),
  'gallery.problem.page.storage': () => t("The page uses the browser's storage (localStorage, sessionStorage, IndexedDB, cookies or caches); a tile keeps its state in its data."),
  'gallery.problem.page.code': () => t("The page loads code while it runs (import(), a worker); a tile's page has its code inline."),
  'gallery.problem.page.remote': () => t("The page loads a picture, a stylesheet, a font or a document from elsewhere; a tile's page has all of it inline."),
  'gallery.problem.page.script_source': (v) => t('The page loads a script from {host}; scripts may come only from cdn.jsdelivr.net and cdnjs.cloudflare.com.', vals(v)),
  'gallery.problem.page.navigates': () => t("The page navigates its own frame or opens a window; a tile's page never does."),
  'gallery.problem.too_costly': () => t('This idea could not be judged within the work a judgment may take. Make its page smaller or simpler.'),
  'gallery.problem.not_judged': () => t('This idea could not be judged in the time a judgment may take, so it is left out. Make its page smaller or simpler.'),
  'gallery.problem.version_lower': (v) => t('The gallery offers version {version} of this idea, lower than version {listed}, which this server lists; it keeps that one.', vals(v)),
  'gallery.problem.page.imports': () => t('A script of the page imports a module from elsewhere. A tile shared with everyone loads code from elsewhere only with <script src>, at an exact version and with integrity.'),
  'gallery.problem.page.unpinned': (v) => t('The page loads {address} without an exact version. A tile shared with everyone names one, such as …@1.2.3/…, never a range, latest or a branch (from GitHub: a full commit).', vals(v)),
  'gallery.problem.page.unhashed': (v) => t("The page loads {address} without its hash. A tile shared with everyone adds integrity=\"sha384-…\" and crossorigin=\"anonymous\" to that <script>: the value is the file's SHA-384, written in base64.", vals(v)),
  'gallery.problem.project_missing': (v) => t("widget.json names the project {name}, which the gallery does not have in projects/{name}/.", vals(v)),
  'gallery.problem.project_failed': (v) => t("widget.json names the project {name} of the gallery, which does not pass its check.", vals(v)),
  'gallery.problem.project_name': (v) => t("{name} is not a project's name: lowercase letters, digits and _, starting with a letter, at most 32 characters, and none of public, board, information_schema and pg_….", vals(v)),
  'gallery.problem.project_files': () => t("A project's folder holds exactly project.json and lock.txt: no other file, no folder and no link."),
  'gallery.problem.project_json': (v) => t("project.json is not accepted as it is: {problem}", vals(v)),
  'gallery.problem.project_index': (v) => t("The gallery's index does not describe this project as it should: {problem}", vals(v)),
  'gallery.problem.lock': (v) => t("lock.txt is not a lock as a workspace takes it: {problem}", vals(v)),
  'gallery.problem.project_version_lower': (v) => t("The gallery offers version {version} of this project, lower than version {listed}, which this server lists; it keeps that one.", vals(v)),
  'gallery.problem.project_gone': (v) => t("The gallery does not have the project {name} any more as this tile was proposed with it, so it is not sent; propose the tile again.", vals(v)),
  'gallery.problem.project_too_large': (v) => t("This file is larger than {kb} KB, the most a project's {file} may be.", vals(v)),

  // --- Taking from the library (runner) ----------------------------
  'take.no_name': (v) => t('There is no free name for {name}: widgets/{name}/ and the next 49 names are taken.', vals(v)),
  'take.memory_there': (v) => t('The board has this tile already, or it was taken off the board and waits under +: widgets/{name}/.', vals(v)),
  'take.no_commits': () => t('The workspace repository has no commits yet, so nothing can be added to it.'),
  'take.failed': (v) => t('The tile could not be added: {error}', vals(v)),
  'take.unplaced': (v) => t('{title} was added, but its tile could not be placed: board.json is not a board to add to.', vals(v)),
  'update.no_tile': (v) => t('There is no tile widgets/{name}/ in the workspace now, so nothing was updated.', vals(v)),
  'update.no_source': (v) => t('widgets/{name}/ has no record of being taken from this source now, so nothing was updated.', vals(v)),
  'update.changed': (v) => t('widgets/{name}/ changed since the update was shown, so nothing was updated. Look at the update again.', vals(v)),
  'update.failed': (v) => t('The tile could not be updated: {error}', vals(v)),
  'update.playbook_changed': (v) => t('The instructions for the assistant of widgets/{name}/ changed since the update was shown, so nothing was updated. Look at the update again.', vals(v)),

  // --- Switching a tile's instructions for the assistant off and on (runner) ----------------------------
  'playbook.no_tile': (v) => t('There is no tile widgets/{name}/ in the workspace now, so its instructions for the assistant were not switched on.', vals(v)),
  'playbook.changed': (v) => t('The instructions for the assistant of widgets/{name}/ changed in the workspace meanwhile, so nothing was switched on. Look at them again.', vals(v)),
  'playbook.failed': (v) => t('The instructions for the assistant could not be switched: {error}', vals(v)),
};

const PLACE = /\{[a-zA-Z][a-zA-Z0-9]*\}/;
const DEPTH_MAX = 3;

/**
 * The page's words for `said`, or null when it lacks the code of it or of a sentence inside it, or
 * the said is not one (the hub checks every said, saidOf; the page does not count on it). Only the
 * table's own codes count: a code such as "constructor" finds nothing.
 */
function render(said: unknown, depth: number): string | null {
  if (depth > DEPTH_MAX || !said || typeof said !== 'object' || Array.isArray(said)) return null;
  const { code, values: given } = said as { code?: unknown; values?: unknown };
  if (typeof code !== 'string' || !Object.hasOwn(SAID_SENTENCES, code)) return null;
  const sentence = SAID_SENTENCES[code];
  if (!sentence) return null;
  if (given !== undefined && (!given || typeof given !== 'object' || Array.isArray(given))) return null;
  const values: Values = {};
  for (const [name, value] of Object.entries(given ?? {})) {
    if (Object.hasOwn(Object.prototype, name)) return null;
    if (typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) values[name] = value;
    else {
      const inner = render(value, depth + 1);
      if (inner === null) return null;
      values[name] = inner;
    }
  }
  const out = sentence(values);
  // A place left without its value: the said is not the one this page knows.
  return typeof out !== 'string' || PLACE.test(out) ? null : out;
}

/**
 * A sentence of the hub or the runner in the page's language: its code's sentence, else its English
 * text. An English page shows the text as it came, which is the same sentence (said.test.ts).
 */
export function saidText(text: string, said: Said | null | undefined): string {
  if (!said || language() === 'en') return text;
  return render(said, 0) || text;
}

/**
 * A sentence the page keeps in its state and shows later: the hub's or the runner's text with its
 * said, or one of the page's own, as a function, so that it is read in the language of the moment
 * it is shown, also after a switch of the language.
 */
export type Told = { text: string; said?: Said | null } | (() => string);

/** What a kept sentence says now, in the page's language. */
export function toldText(told: Told): string {
  return typeof told === 'function' ? told() : saidText(told.text, told.said);
}
