// The notices: one place for what waits for the person, what is broken, what is new, and for an
// administrator what the server asks of them. The bell in the bar (Chrome.tsx) opens the panel, a
// popover under it on a wide screen and the whole screen on a phone. The hub lists the entries
// (GET /api/notices, with the facts of each kind); the page makes their words here, in the page's
// language, and adds the problems only it knows: problems in the tiles' files, a tile that stopped
// or ran into an error, a refresh that did not run. Titles from tiles, people and the gallery, and a
// routine's words, are strangers' text: they are shown as text, never as markup.
//
// Every New entry and every problem can be put away, one by one or all at once ("Clear all"): a
// problem stays away until it happens again (its key names the occurrence), and its tile's own mark
// stays. What waits for an answer and the administrator's entries stay until they are answered. The
// hub keeps what was put away, the page's own problems too, so that it holds on every device.

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { startLogin, useSignIn } from '../agents/index.ts';
import { AGENT_SERVICES, failureWords, folderOf, hasOwnPage, hasPinnedWidget, parseWidgetRef, refreshCause, repairOffered, type AccountUser, type Ask, type BoardResponse, type Notice, type NoticeGroup, type PreparedAsk, type ProposedContents } from '../shared/index.ts';
import { useAction } from '../action.ts';
import { outcomeText } from '../ask-words.ts';
import { useAskingTiles } from '../asking.ts';
import { canReach, errorSentence, type BoardClient, type ClientState } from '../client.ts';
import { fullTime, navigate, relativeTime, replaceSearch, SETTINGS_ENTRY, useNow, useSearch } from '../hooks.ts';
import { repairRule, uncheckedText } from '../day/index.ts';
import { retryWorkspace, showFirstSteps, TermsDialog } from '../entry/index.ts';
import { formatDate, formatNumber, language, t } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import { openProposal } from '../parts/open-proposal.ts';
import { TileUpdateWindow } from '../parts/tile-update-window.ts';
import { settingsPath, settingsPlace, type ShownEntry } from '../settings-place.ts';
import { boardPathOf, openOnBoard } from '../sheet.ts';
import { showWhenThere } from '../show-place.ts';
import { endedSentence, endedText, joinAnd, sharedTitle, shownTitle, tileNameOutside } from '../tile-names.ts';
import { hostFailure } from '../words/gallery-host.ts';
import { AskAnswers, askedNote, AsksDialog, StopAsksDialog } from './AskOthers.tsx';
import { PreparedAskWindow } from './AskPrepared.tsx';
import { BackIcon, BellIcon, CloseIcon, SpinnerIcon } from './icons.tsx';
import { SharedFolderDialog } from './FolderShare.tsx';
import { jobErrorText } from './Jobs.tsx';
import { ProposedAnswers, proposedLine, ProposedLook, ProposedThings } from './Proposed.tsx';
import { answerShownNotes, NoNotesDialog, NotesOfDialog } from '../notes/index.ts';
import { LoadingRows } from './Skeleton.tsx';
import { askedLabel } from './SettingsCards.tsx';
import { TileRunDialog } from './TileRun.tsx';
import { PlaybookDialog } from './Playbooks.tsx';
import { WidgetHistoryDialog } from './WidgetHistory.tsx';

/** What a button of an entry does: leads somewhere (the panel closes), or acts here (it stays open, for an error). */
interface Action {
  label: string;
  run: () => void | Promise<void>;
  /** The panel stays open while it runs, and says why when it fails. */
  stays?: boolean;
  disabled?: boolean;
}

/** An entry as the panel shows it: the hub's, or one only the page knows (`page:` keys). */
interface Entry {
  key: string;
  kind: string;
  group: NoticeGroup;
  at: string | null;
  unread: boolean;
  title: string;
  sentence: string | null;
  /** A script's own words, under the sentence and in quotation marks. */
  quote: string | null;
  action: Action | null;
  /** A change of a tile that the assistant proposes: what it does and its answers stand right here. */
  proposed?: { made: ProposedContents; title: string; onLook: () => void };
  /** A question about a tile: its answers stand right here, each one press. */
  ask?: Ask;
  /** A second way beside `action`: a failing tile's repair, where something else is likelier to help. */
  also: Action | null;
  /** How it is put away (`name`: the button's name, with the entry's title); null where it stays until the thing is resolved. */
  dismiss: { label: string; name: string; run: () => Promise<void> } | null;
  /** A problem that is normal, as a workspace on the person's own computer that is switched off: listed, but it lights no dot and carries no red mark. */
  quiet?: boolean;
}

/** A dialog the panel opens: it stays when the panel closes. */
type PanelDialog =
  | { kind: 'tile-run'; connectorId: string; connector: string; widget: string; title: string }
  | { kind: 'update'; widget: string; title: string }
  | { kind: 'playbook'; widget: string; title: string }
  | { kind: 'history'; widget: string; title: string }
  | { kind: 'terms' }
  | { kind: 'proposed'; id: number }
  | { kind: 'asks'; widget: string; title: string }
  | { kind: 'stop-asks'; ask: Ask }
  | { kind: 'prepared-ask'; prepared: PreparedAsk }
  | { kind: 'notes-of'; owner: AccountUser }
  | { kind: 'no-notes'; owner: AccountUser }
  | { kind: 'shared-folder'; owner: string; tiles: { ref: string; title: string }[]; name: string };

/** What the words and buttons of the entries need. */
interface Context {
  board: BoardResponse;
  state: ClientState;
  client: BoardClient;
  now: number;
  openDialog: (dialog: PanelDialog) => void;
  /** The tiles on the open page that ask for their missing key themselves: no notice says it again. */
  asking: ReadonlySet<string>;
  /** A sign-in of an AI shows on the page already. */
  signingIn: boolean;
}

const GROUP_TITLES: Record<NoticeGroup, () => string> = {
  waiting: () => t('Waiting for you'),
  problems: () => t('Problems'),
  new: () => t('New'),
  admin: () => t('For the administrator'),
};

/** Opens the settings at an entry, over the board, and shows a part of it when one is named. */
function openSettings(entry: ShownEntry, part?: string): void {
  navigate(settingsPath(entry), { state: { [SETTINGS_ENTRY]: true }, scroll: false });
  if (part) showWhenThere(part);
}

/** Goes to a page and shows a part of it. */
function goTo(path: string, part: string): void {
  navigate(path);
  showWhenThere(part);
}

/** Shows one of the person's tiles: on the board, or, for a tile in a folder, opened over its folder. */
function showTile(board: BoardResponse, widget: string): void {
  if (folderOf(board.board.pinned, widget)) openOnBoard(board.board.pinned, widget);
  else goTo('/', `article.tile[data-widget="${CSS.escape(widget)}"]`);
}

/** A tile's title as an entry says it: the hub's, the board's, else its name; with its folder's name for a tile in one. */
function tileTitle(board: BoardResponse, tile: { widget: string; title: string | null }): string {
  return tileNameOutside(board, tile.widget, tile.title ?? shownTitle(board.widgets[tile.widget]?.manifest) ?? tile.widget);
}

/** The routine in Settings, Routines. */
function lookAtRoutine(id: string): Action {
  return { label: t('Look at it'), run: () => openSettings('routines', `.routine-row[data-routine="${CSS.escape(id)}"]`) };
}

/** The builder's chat on the board, with `request` in its input for the person to send; null for a person without a builder. */
function askBuilder({ state, client }: Context, label: string, request: string): Action | null {
  if (state.noBuilder) return null;
  return {
    label,
    run: () => {
      client.askBuilder(request);
      navigate('/');
    },
  };
}

type RefreshFailed = Notice & { kind: 'refresh-failed' };

/**
 * The repair of a tile whose script fails run after run: the request names the tile, when it last
 * worked and how often it failed. The error's text is not in it, since it can be a stranger's and
 * would stand there as the person's own words: the builder finds it with bin/board check. Null before
 * enough failures, from a runner that does not count them, and where no builder can do it.
 */
function repairAction(notice: RefreshFailed, ctx: Context, allTheSame: boolean): Action | null {
  const name = notice.tile.widget;
  const info = ctx.board.widgets[name];
  const status = info?.refresh;
  if (!status?.failing || status.ok !== false || !info?.manifest.refresh || !repairOffered(status.failing, info.manifest.refresh.every)) return null;
  // Without a workspace there is no builder's run and no script.
  if (ctx.state.workspaceMode === 'hub') return null;
  const request = status.lastSuccess
    ? t('The tile {name} last refreshed on {when}; since then its script has failed {n} times in a row. Repair it and change only this tile.', {
        name,
        when: fullTime(status.lastSuccess),
        n: status.failing.times,
      })
    : t('The tile {name} has not refreshed once yet; its script has failed {n} times in a row. Repair it and change only this tile.', {
        name,
        n: status.failing.times,
      });
  return askBuilder(ctx, allTheSame ? t('Have it repaired all the same') : t('Have it repaired'), request);
}

/**
 * A tile whose script failed, from a runner that counts: since when, what is probably the matter
 * (shared/refresh-trouble.ts), and what helps first. A change of the tile just before it began comes
 * before every cause: taking it back is the surest way.
 */
function describeFailing(notice: RefreshFailed, ctx: Context): Pick<Entry, 'sentence' | 'action'> & { quote: string | null; also: Action | null } {
  const { board, now } = ctx;
  const name = notice.tile.widget;
  const title = tileTitle(board, notice.tile);
  const info = board.widgets[name]!;
  const status = info.refresh!;
  const { manifest } = info;
  const since = status.lastSuccess ? t('Not refreshed since {when}.', { when: clockOrDay(status.lastSuccess, now) }) : t('Not refreshed once yet.');
  const show: Action = { label: t('Show'), run: () => showTile(board, name) };
  // The runner's own sentence comes in the page's language; the script's words are quoted.
  const words = failureWords(status.message);
  const own = status.messageSaid ? saidText(status.message.trim(), status.messageSaid) : null;
  const said = own ? { quote: own } : { quote: words ? t('The script said: “{words}”', { words }) : null };
  const after = (sentence: string, action: Action) => ({ ...said, sentence: `${since} ${sentence}`, action, also: repairAction(notice, ctx, true) });
  if (notice.changed) {
    return after(t('That began shortly after a change, which its history can take back.'), {
      label: t('Look at its history'),
      run: () => ctx.openDialog({ kind: 'history', widget: name, title }),
    });
  }
  const hasKey = (manifest.refresh?.secrets?.length ?? 0) > 0 || manifest.connect !== undefined;
  switch (refreshCause(status.message, { hasKey, newer: info.update !== undefined })) {
    case 'key': {
      const sentence = t('The service probably refuses its key or its sign-in, or it is missing.');
      // A tile that signs in with its connect script is connected again from its own menu.
      return after(sentence, manifest.connect ? show : { label: t('Look at the key'), run: () => openSettings('secrets') });
    }
    case 'service': {
      const next = status.nextRun && Date.parse(status.nextRun) > now ? ` ${t('The next try is {when}.', { when: relativeTime(status.nextRun, now) })}` : '';
      return after(`${t('The service probably cannot be reached now or has too much to do.')}${next}`, show);
    }
    case 'update':
      return after(t('There is a newer version of this tile, which may help.'), { label: t('Look at the update'), run: () => ctx.openDialog({ kind: 'update', widget: name, title }) });
    case 'script': {
      const repair = repairAction(notice, ctx, false);
      return { ...said, sentence: repair ? `${since} ${t('Its script probably no longer fits what the service answers.')}` : since, action: repair ?? show, also: null };
    }
  }
}

/** The words and the buttons of one of the hub's entries. */
function describe(notice: Notice, ctx: Context): Pick<Entry, 'title' | 'sentence' | 'action' | 'ask' | 'proposed'> & { quote?: string | null; also?: Action | null; dismiss?: Entry['dismiss']; quiet?: boolean } {
  const { board, state, client, now } = ctx;
  switch (notice.kind) {
    case 'routine-proposed': {
      const tile = notice.tile ? tileTitle(board, notice.tile) : null;
      return {
        title: t('{routine} waits for your yes', { routine: notice.routine.title }),
        // Who proposed it, where its run is still known.
        sentence:
          notice.by === 'builder'
            ? tile
              ? t('A routine the builder proposed for the tile “{tile}”.', { tile })
              : t('A routine the builder proposed.')
            : notice.by === 'assistant'
              ? tile
                ? t('A routine the assistant proposed for the tile “{tile}”.', { tile })
                : t('A routine the assistant proposed.')
              : tile
                ? t('A routine for the tile “{tile}”.', { tile })
                : null,
        action: lookAtRoutine(notice.routine.id),
      };
    }
    case 'routine-wants':
      return {
        title: t('{routine} asks for more', { routine: notice.routine.title }),
        sentence: t('It was changed and waits for your yes again.'),
        action: lookAtRoutine(notice.routine.id),
      };
    case 'routine-change':
      return {
        title: t('A change of {tile} waits for your yes', { tile: notice.routine.title }),
        sentence: t('The routine goes on as it is until then.'),
        action: lookAtRoutine(notice.routine.id),
      };
    case 'settings-proposal':
      return {
        title: t('A change of your settings waits for your yes'),
        sentence: joinAnd(notice.settings.map(askedLabel)),
        action: {
          label: t('Look at it'),
          run: () => {
            navigate('/');
            void client.showAnswerOf(notice.conversation, notice.run);
          },
        },
      };
    case 'job-request': {
      const request = state.jobs?.requests.find((r) => r.id === notice.request);
      const job = request?.title || state.jobs?.jobs.find((j) => j.widget === notice.tile.widget && j.job === notice.job)?.title || notice.job;
      return {
        title: t('The builder asks to start {job}', { job }),
        sentence: t('On the tile “{tile}”. Nothing runs until you start it.', { tile: tileTitle(board, notice.tile) }),
        action: { label: t('Start'), stays: true, run: () => client.answerJobRequest(notice.request, true, request?.input ?? undefined) },
      };
    }
    case 'project-request':
      return {
        title: notice.change === 'add' ? t('A project waits for your yes: {name}', { name: notice.title }) : t('An update of {name} waits for your yes', { name: notice.title }),
        sentence: null,
        action: { label: t('Open Projects'), run: () => openSettings('projects') },
      };
    case 'setting-proposal': {
      const label = (notice.label && (notice.label[language()] ?? notice.label.en)) || notice.setting;
      return {
        title: notice.by === 'builder' ? t('The builder suggests a value for “{setting}”', { setting: label }) : t('The assistant suggests a value for “{setting}”', { setting: label }),
        sentence: t('A setting of the project {project}. Nothing changes until you set it.', { project: notice.projectTitle }),
        action: { label: t('Open Projects'), run: () => openSettings('projects', `[data-project="${CSS.escape(notice.project)}"] .project-proposals`) },
      };
    }
    case 'table-grant':
      return {
        title: t('The assistant asks to write to the table {table}', { table: notice.table }),
        sentence: t('Say yes or no in the database settings.'),
        action: { label: t('Open Database'), run: () => openSettings('database', '[data-testid="assistant-tables"]') },
      };
    case 'tile-run': {
      const title = tileTitle(board, notice.tile);
      const runsAt = board.widgets[notice.tile.widget]?.runsAt;
      return {
        title: notice.state === 'changed' ? t('{tile} changed: allow it at home again', { tile: title }) : t('{tile} waits for your yes to run at home', { tile: title }),
        sentence: t('It runs at your connector “{connector}”.', { connector: notice.connector }),
        action: {
          label: t('Look at it'),
          run: () =>
            runsAt?.connectorId
              ? ctx.openDialog({ kind: 'tile-run', connectorId: runsAt.connectorId, connector: notice.connector, widget: notice.tile.widget, title })
              : openSettings('connectors'),
        },
      };
    }
    case 'proposed-data': {
      // As it stands by now, where the page has heard since.
      const made = state.proposed?.proposed.find((one) => one.id === notice.proposed.id) ?? notice.proposed;
      const title = tileTitle(board, notice.tile);
      return {
        title: t('A change of {tile} waits for your yes', { tile: title }),
        sentence: proposedLine(made),
        action: null,
        proposed: { made, title, onLook: () => ctx.openDialog({ kind: 'proposed', id: made.id }) },
      };
    }
    case 'signin': {
      const agent = AGENT_SERVICES[notice.agent];
      return {
        title: notice.ended
          ? t('Your sign-in to {agent} has ended', { agent })
          : t('Your sign-in to {agent} ends soon', { agent }),
        sentence: notice.ended
          ? t('Sign in again to use the chat.')
          : t('Sign in again before {date}, so that the chat keeps working.', { date: formatDate(notice.expiresAt, { day: 'numeric', month: 'long' }) }),
        action: { label: t('Sign in again'), disabled: ctx.signingIn, run: () => startLogin(notice.agent) },
      };
    }
    case 'terms':
      return {
        title: notice.state === 'changed' ? t('The terms of use of this server have changed') : t('This server has terms of use'),
        sentence: t('Read them, then accept them.'),
        action: { label: t('Read the terms'), run: () => ctx.openDialog({ kind: 'terms' }) },
      };
    case 'address':
      return {
        title: t('Add e-mail address'),
        sentence: t('So that you can set a new password yourself if you forget yours.'),
        action: { label: t('Add one'), run: () => openSettings('address') },
      };
    case 'workspace-failed': {
      const workspace = state.onboarding?.workspace;
      return {
        title: t('Your AI’s place on this server could not be set up'),
        sentence: workspace?.message ? saidText(workspace.message, workspace.messageSaid) : null,
        action: {
          label: t('Open First steps'),
          run: () => {
            showFirstSteps('ai');
            navigate('/');
          },
        },
      };
    }
    case 'wake-failed':
      return {
        title: t('Your AI could not be woken'),
        sentence: notice.reason === 'full' ? t('The server is full at the moment.') : null,
        action: { label: t('Try again'), stays: true, run: () => client.wakeWorkspace() },
      };
    case 'workspace-offline':
      return {
        title: t('Your AI is offline'),
        sentence: t('The board still works; scripts, answers and restores wait until it is back.'),
        action: null,
        // A computer of the person's own that is switched off is normal; one the server made is not.
        quiet: notice.mode === 'byo',
      };
    case 'storage-over':
      return {
        title: t('Your space is full'),
        sentence: t('Scripts that write files and jobs wait until you make room.'),
        action: { label: t('Open Database'), run: () => openSettings('database', '[data-testid="allowance"]') },
      };
    case 'routine-failed':
      return {
        title: notice.skipped ? t('{routine} was skipped', { routine: notice.routine.title }) : t('{routine} failed', { routine: notice.routine.title }),
        // Why: the hub's or the runner's sentence, as the routine's tile says it.
        sentence: notice.message ? saidText(notice.message, notice.messageSaid) : null,
        action: lookAtRoutine(notice.routine.id),
      };
    // A rule of the person's that says nothing any more: never as if all were well.
    case 'rule-unchecked': {
      const { rule } = notice;
      const look: Action = { label: t('Look at it'), run: () => openSettings('fits', `.routine-row[data-rule="${CSS.escape(rule.id)}"]`) };
      const repair = repairRule({ onHub: state.workspaceMode === 'hub', askAssistant: (text) => client.askAssistant(text) }, rule);
      return {
        title: t('{app} can no longer check “{rule}”', { app: board.appName, rule: rule.say }),
        sentence: uncheckedText({ why: notice.why, tile: tileTitle(board, notice.tile) }),
        action: repair ? { label: t('Have it repaired'), run: repair } : look,
        also: repair ? look : null,
      };
    }
    case 'job-failed': {
      const job = state.jobs?.jobs.find((j) => j.widget === notice.tile.widget && j.job === notice.job);
      const ended = job?.run?.id === notice.run ? job.run : null;
      const input = ended?.input ?? undefined;
      // A job changed since it was shown starts only from its tile's list of jobs, which shows what it runs now.
      const changed = ended?.code === 'job_changed';
      return {
        title: t('{job} failed', { job: job?.title || notice.job }),
        // The job's own sentence, as its tile says it.
        sentence: notice.message ? saidText(notice.message, notice.messageSaid) : t('On the tile “{tile}”.', { tile: tileTitle(board, notice.tile) }),
        action: !job
          ? null
          : changed
            ? { label: t('Look at it'), run: () => goTo(boardPathOf(board.board.pinned, notice.tile.widget), `article.tile[data-widget="${CSS.escape(notice.tile.widget)}"] .tile-menu-button`) }
            : { label: t('Start again'), stays: true, run: () => client.startJob(notice.tile.widget, notice.job, job.digest, input) },
        dismiss: {
          label: t('Put this result away'),
          name: t('Put the result of {job} away', { job: job?.title || notice.job }),
          run: async () => {
            await client.putAwayJob(notice.run);
            await client.loadNotices();
          },
        },
      };
    }
    case 'refresh-failed': {
      const title = tileTitle(board, notice.tile);
      const status = board.widgets[notice.tile.widget]?.refresh;
      const missing = notice.missingSecrets;
      if (missing.length === 0 && status?.ok === false && status.failing) return { title: t('{tile} could not refresh', { tile: title }), ...describeFailing(notice, ctx) };
      return {
        title:
          missing.length > 0
            ? t('{tile} cannot load: a key is missing|{tile} cannot load: {n} keys are missing', { tile: title, n: missing.length })
            : t('{tile} could not refresh', { tile: title }),
        sentence:
          missing.length > 0
            ? t('Not entered yet: {list}', { list: joinAnd(missing) })
            : status?.ok === false
              ? // The script's own output, as the tile shows it.
                saidText(status.message.trim(), status.messageSaid) || null
              : null,
        action: missing.length > 0 ? { label: t('Enter key'), run: () => openSettings('secrets') } : { label: t('Show'), run: () => showTile(board, notice.tile.widget) },
        also: repairAction(notice, ctx, true),
      };
    }
    case 'share':
      return {
        // The shared tile's own title: the viewer's folders say nothing of someone else's tile.
        title: t('{name} shares “{title}” with you', { name: notice.owner.name, title: notice.tile.title ?? shownTitle(board.widgets[notice.ref]?.manifest) ?? notice.tile.widget }),
        sentence: null,
        action: { label: t('Show'), run: () => goTo('/shared', `article.tile[data-widget="${CSS.escape(notice.ref)}"]`) },
      };
    case 'shares':
      return {
        title: t('{name} shared {n} tiles with you', { name: notice.owner.name, n: notice.tiles.length }),
        sentence: joinAnd(notice.tiles.map((tile) => `“${tile.title}”`)),
        action: {
          label: t('Put them into a folder'),
          run: () => ctx.openDialog({ kind: 'shared-folder', owner: notice.owner.name, tiles: notice.tiles, name: notice.folder ?? t('From {name}', { name: notice.owner.name }) }),
        },
      };
    case 'ask': {
      const { ask } = notice;
      return {
        title: t('{name} asks: {text}', { name: ask.asker, text: ask.text }),
        sentence: `${t('On the tile “{tile}”.', { tile: tileTitle(board, notice.tile) })} ${askedNote(ask)}`,
        action: { label: t('No more questions…'), run: () => ctx.openDialog({ kind: 'stop-asks', ask }) },
        ask,
      };
    }
    case 'ask-prepared': {
      const { prepared } = notice;
      const names = prepared.people.filter((person) => !person.not).map((person) => person.name);
      return {
        title: t('“{routine}” prepared a question: {text}', { routine: prepared.routine ?? '', text: prepared.text }),
        sentence: names.length > 0 ? `${t('It goes to {names}.', { names: names.join(', ') })} ${t('Nobody has been asked yet.')}` : t('None of them can be asked now.'),
        action: { label: t('Look at it'), run: () => ctx.openDialog({ kind: 'prepared-ask', prepared }) },
        also: { label: t('No'), stays: true, run: () => client.dropPrepared(prepared.id) },
      };
    }
    case 'shown-notes': {
      const { owner } = notice;
      return {
        title: t('{name} wants to show you {n} page of their notes|{name} wants to show you {n} pages of their notes', { name: owner.name, n: notice.pages }),
        sentence: t('From what their assistant knows. You can only look, and stop any time.'),
        action: {
          label: t('Look#notes'),
          stays: true,
          run: async () => {
            await answerShownNotes(owner.handle, 'look');
            void client.loadNotices();
            ctx.openDialog({ kind: 'notes-of', owner });
          },
        },
        also: { label: t('No…'), run: () => ctx.openDialog({ kind: 'no-notes', owner }) },
      };
    }
    case 'tile-offer': {
      const { offer } = notice;
      const from = t('From @{address}.', { address: offer.owner.handle });
      return {
        title: t('{name} offers you “{title}”', { name: offer.owner.name, title: sharedTitle(offer.title) }),
        sentence: offer.server.standing === 'unproven' ? `${from} ${t('{server} cannot prove that it runs an unchanged Tilee.', { server: offer.server.name })}` : from,
        action: { label: t('Look at it'), run: () => goTo('/shared', `[data-offer="${CSS.escape(offer.ref)}"]`) },
      };
    }
    case 'ask-ended':
      return {
        title: outcomeText(notice.ask),
        sentence: t('On the tile “{tile}”.', { tile: tileTitle(board, notice.tile) }),
        action: { label: t('See the answers'), run: () => ctx.openDialog({ kind: 'asks', widget: notice.ask.ref, title: tileTitle(board, notice.tile) }) },
      };
    case 'proposal':
      return {
        title:
          notice.state === 'merged'
            ? t('“{title}” is in the gallery for everyone now', { title: notice.title })
            : notice.state === 'declined'
              ? t('Your proposal of “{title}” was declined', { title: notice.title })
              : notice.state === 'closed'
                ? t('Your proposal of “{title}” was closed', { title: notice.title })
                : t('Your proposal of “{title}” could not be sent', { title: notice.title }),
        sentence: notice.reason ? t('The administrator wrote: “{reason}”', { reason: notice.reason }) : null,
        action: { label: t('Show'), run: () => goTo('/gallery', `[data-proposal="${CSS.escape(notice.proposal)}"]`) },
      };
    case 'proposal-failed': {
      const tile = notice.tile;
      return {
        title: t('“{title}” could not go to the gallery for everyone', { title: notice.title }),
        sentence: t('The gallery has version {version} of it already. Propose it again as the next version.', { version: formatNumber(notice.has) }),
        action: {
          label: t('Look at it'),
          run: () => {
            if (!tile) return goTo('/gallery', `[data-proposal="${CSS.escape(notice.proposal)}"]`);
            // The tile's Share dialog at its copies for others, where it is proposed again.
            if (window.location.pathname !== '/gallery') navigate('/');
            client.askShare(tile.widget);
          },
        },
      };
    }
    case 'update': {
      const title = tileTitle(board, notice.tile);
      return {
        title: t('A newer version of “{title}”', { title }),
        sentence:
          notice.to !== null
            ? t('Version {version}. Your copy on the board stays as it is until you say yes.', { version: formatNumber(notice.to) })
            : t('Your copy on the board stays as it is until you say yes.'),
        action: { label: t('Look at the update'), run: () => ctx.openDialog({ kind: 'update', widget: notice.tile.widget, title }) },
      };
    }
    case 'playbook-stopped': {
      const title = tileTitle(board, notice.tile);
      return {
        title: t('The instructions for “{title}” are off', { title }),
        sentence:
          notice.why === 'hidden'
            ? t('An administrator of this server hid the tile they came with, so your assistant no longer follows them.')
            : t('The gallery took the tile they came with away, so your assistant no longer follows them. You can switch them on again.'),
        action: { label: t('Look at them'), run: () => ctx.openDialog({ kind: 'playbook', widget: notice.tile.widget, title }) },
      };
    }
    case 'given':
      return {
        title: t('New on your board: {title}', { title: tileTitle(board, notice.tile) }),
        sentence: t('For your own notes, which you can link with each other. It is the last one on the board. If you do not need it, take it off, and it stays off.'),
        action: { label: t('Show'), run: () => showTile(board, notice.tile.widget) },
      };
    case 'copy-ready': {
      const title = tileTitle(board, notice.tile);
      return {
        title: t('Your copy of “{title}” is ready', { title }),
        sentence: t('With made-up data in place of yours. Look at it, then say who may take it.'),
        action: {
          label: t('Look at it'),
          run: () => {
            // The tile's Share dialog at its copies for others, over the board, or over the gallery that has it too.
            if (window.location.pathname !== '/gallery') navigate('/');
            client.askShare(notice.tile.widget);
          },
        },
      };
    }
    case 'routine-told':
      return {
        title: notice.excerpt ? t('{routine}: {excerpt}', { routine: notice.routine.title, excerpt: notice.excerpt }) : t('{routine} has something for you', { routine: notice.routine.title }),
        sentence: t('From a routine you chose to be told about.'),
        action: null,
      };
    case 'job-done': {
      const job = state.jobs?.jobs.find((j) => j.widget === notice.tile.widget && j.job === notice.job);
      const run = job?.run?.id === notice.run ? job.run : null;
      return {
        title: t('{job} is done', { job: job?.title || notice.job }),
        // What the job said at its end, as its tile knows it.
        sentence: run?.message ? saidText(run.message, run.messageSaid) : t('On the tile “{tile}”.', { tile: tileTitle(board, notice.tile) }),
        action: null,
      };
    }
    case 'admin-proposal':
      return {
        title: t('“{title}” is proposed for everyone', { title: notice.title }),
        sentence: t('By @{handle}.', { handle: notice.handle }),
        action: {
          label: t('Open Proposals'),
          run: () => {
            openSettings('proposals');
            openProposal.set(notice.proposal);
          },
        },
      };
    case 'admin-workspace-failed':
      return {
        title: t('The workspace of @{handle} could not be made', { handle: notice.handle }),
        sentence: null,
        action: { label: t('Try again'), stays: true, run: () => retryWorkspace(notice.handle) },
      };
    case 'admin-removal':
      return {
        title: t('Remove the workspace of @{handle} by hand', { handle: notice.handle }),
        sentence: t('The account was deleted {when}, and its workspace could not be removed.', { when: relativeTime(notice.deletedAt, now) }),
        action: { label: t('Open Accounts'), run: () => openSettings('accounts', '[data-testid="workspace-removals"]') },
      };
    case 'admin-terms':
      return {
        title: t('{n} person has not accepted the terms of use|{n} people have not accepted the terms of use', { n: notice.count }),
        sentence: null,
        action: { label: t('Open Accounts'), run: () => openSettings('accounts', '[data-testid="terms-missing"]') },
      };
    case 'admin-gallery-account':
      return {
        title: t('The gallery account does not work'),
        sentence: hostFailure(notice.failure),
        action: { label: t('Open Proposals'), run: () => openSettings('proposals') },
      };
  }
}

/** The widget whose folder a file of the board's problems is in, if any. */
function widgetOfFile(file: string): string | null {
  const match = /^widgets\/([^/]+)(\/|$)/.exec(file);
  return match ? match[1]! : null;
}

/** The codes of a board file that could not be read at all: missing, no file, no JSON object. */
const UNREADABLE = new Set(['problem.file_missing', 'problem.not_a_file', 'problem.invalid_json', 'problem.not_object', 'problem.theme_missing', 'problem.theme_not_object']);

/** Whether a problem says its file could not be read at all; one without a code is the system's own reason why it could not be read. */
function unreadable(problem: BoardResponse['problems'][number]): boolean {
  return problem.messageSaid ? UNREADABLE.has(problem.messageSaid.code) : problem.level === 'error';
}

/** A short mark of a text (FNV-1a), so that a key names a problem's words without carrying them. */
function markOf(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(36);
}

/**
 * The problems only the page knows: in the tiles' files, a tile that stopped or ran into an error, a
 * refresh that did not run. Each key names the occurrence (the file and its problem's words, the
 * tile and its error's words, the refresh's run), so that one put away shows again when it is
 * another. With accounts the hub keeps what was put away; without, nothing can be put away.
 */
function pageProblems(ctx: Context): Entry[] {
  const { board, state, client } = ctx;
  const server = board.mode === 'server';
  const away = new Set(state.noticesPageDismissed);
  const entry = (key: string, title: string, sentence: string | null, widget: string | null): Entry => ({
    key,
    kind: key.split(':')[1]!,
    group: 'problems',
    at: null,
    unread: false,
    title,
    sentence,
    quote: null,
    also: null,
    action: widget ? { label: t('Show'), run: () => showTile(board, widget) } : null,
    dismiss: server ? { label: t('Dismiss'), name: t('Dismiss “{title}”', { title }), run: () => client.dismissNotice(key) } : null,
  });
  const titleOf = (widget: string) => tileNameOutside(board, widget, shownTitle(board.widgets[widget]?.manifest) ?? widget);
  // The one thing to do about a broken file: the builder's chat on the board, with the request in its input.
  const fix = (request: string): Action | null => askBuilder(ctx, t('Ask the builder to fix it'), request);
  const out: Entry[] = [];
  // The board's own two files: one entry each, whatever their problems.
  const said = new Set<'board' | 'theme'>();
  // A tile that cannot be shown: one entry for all its files' problems, in the person's words; the files and the parser's words are the builder's.
  const broken = new Map<string, string[]>();
  for (const problem of board.problems) {
    // The workspace has never connected: the board, the First steps card and the bar say how far it is.
    if (problem.messageSaid?.code === 'problem.no_snapshot') continue;
    const widget = widgetOfFile(problem.file);
    const occurrence = `${problem.file}\n${problem.message}`;
    if (widget && !board.widgets[widget]) {
      broken.set(widget, [...(broken.get(widget) ?? []), occurrence]);
      continue;
    }
    const key = `page:problem:${markOf(occurrence)}`;
    // A tile of another account that is not shared any more: who stopped, by its last title, never its reference.
    const gone = problem.messageSaid?.code === 'problem.not_shared' ? String(problem.messageSaid.values?.ref ?? '') : '';
    // One from another server that has not come: nothing for the person to do.
    const waits = problem.messageSaid?.code === 'problem.server_waits' ? board.ended?.[String(problem.messageSaid.values?.ref ?? '')] : undefined;
    if (waits) {
      out.push({ ...entry(key, endedSentence(waits), endedText(waits), null), quiet: true });
      continue;
    }
    if (gone) {
      const ended = board.ended?.[gone];
      out.push({
        ...entry(key, ended ? endedSentence(ended) : t('A tile on your board is not shared with you'), null, null),
        action: (board.view ?? 'draft') === 'draft' && hasPinnedWidget(board.board.pinned, gone) ? { label: t('Take it off my board'), run: () => void client.takeOffBoard(gone).catch(() => {}) } : null,
      });
      continue;
    }
    if (problem.file === 'board.json' && unreadable(problem)) {
      if (!said.has('board')) {
        said.add('board');
        out.push({
          ...entry(key, t('Your board could not be read'), t('It shows no tiles until it is fixed.'), null),
          action: fix(t('My board cannot be read: board.json is missing or broken. Fix it so that my tiles show again.')),
        });
      }
      continue;
    }
    if (problem.file === 'theme.json' && unreadable(problem)) {
      if (!said.has('theme')) {
        said.add('theme');
        out.push({
          ...entry(key, t('Your board’s look could not be read'), t('It shows the standard look until you choose one in {place}.', { place: settingsPlace('look') }), null),
          action: { label: t('Choose a look'), run: () => openSettings('look') },
        });
      }
      continue;
    }
    out.push(
      entry(
        key,
        widget ? t('Something is wrong in “{tile}”', { tile: titleOf(widget) }) : t('Something is wrong in {file}', { file: problem.file }),
        // The hub's or the runner's sentence in the page's language.
        saidText(problem.message, problem.messageSaid),
        widget,
      ),
    );
  }
  for (const [widget, occurrences] of broken) {
    out.push({
      ...entry(`page:problem:${markOf(occurrences.join('\n'))}`, t('The tile “{tile}” can’t be shown', { tile: tileNameOutside(board, widget, widget) }), t('A file of it is broken.'), null),
      action: fix(t('The tile {name} cannot be shown: one of its files is broken. Fix it so that the tile shows again.', { name: widget })),
    });
  }
  for (const [widget, trouble] of Object.entries(state.tileTrouble)) {
    out.push(
      trouble.stopped
        ? entry(`page:stopped:${markOf(`${widget}\n${trouble.message}`)}`, t('{tile} stopped', { tile: titleOf(widget) }), trouble.message, widget)
        : entry(`page:error:${markOf(`${widget}\n${trouble.message}`)}`, t('{tile} ran into an error', { tile: titleOf(widget) }), trouble.message, widget),
    );
  }
  for (const trigger of state.triggers) {
    if (trigger.type !== 'refresh' || trigger.status !== 'failed' || !trigger.widget || parseWidgetRef(trigger.widget)) continue;
    const said = entry(
      `page:refresh:${trigger.id}`,
      t('The refresh of {tile} did not run', { tile: titleOf(trigger.widget) }),
      // Why it did not run: the runner's sentence in the page's language.
      trigger.message ? saidText(trigger.message, trigger.messageSaid) : null,
      trigger.widget,
    );
    // Put away here, it goes from its tile too, whose strip sent the person here.
    const away = said.dismiss;
    const run = async () => {
      await away?.run();
      client.dismissTrigger(trigger.id);
    };
    out.push(away ? { ...said, dismiss: { ...away, run } } : said);
  }
  return out.filter((e) => !away.has(e.key));
}

/** Every entry the panel shows, by group in the panel's order. */
function entriesOf(ctx: Context): Entry[] {
  const told = (notice: Notice) => notice.kind === 'refresh-failed' && notice.missingSecrets.length > 0 && ctx.asking.has(notice.tile.widget);
  const hub = (ctx.state.notices ?? []).filter((notice) => !told(notice)).map((notice): Entry => {
    const words = describe(notice, ctx);
    return {
      key: notice.key,
      kind: notice.kind,
      group: notice.group,
      at: notice.at,
      unread: notice.unread === true,
      title: words.title,
      sentence: words.sentence,
      quote: words.quote ?? null,
      action: words.action,
      also: words.also ?? null,
      quiet: words.quiet === true,
      ask: words.ask,
      proposed: words.proposed,
      dismiss:
        words.dismiss ??
        (notice.dismissable
          ? {
              label: t('Dismiss'),
              name: t('Dismiss “{title}”', { title: words.title }),
              run: () => ctx.client.dismissNotice(notice.key),
            }
          : null),
    };
  });
  const page = pageProblems(ctx);
  const order: NoticeGroup[] = ['waiting', 'problems', 'new', 'admin'];
  return order.flatMap((group) => [...hub.filter((e) => e.group === group), ...(group === 'problems' ? page : [])]);
}

/** What the bell's dot says: a problem; something that waits, is new and unread, or is the administrator's to do; or nothing. */
type Dot = 'problem' | 'waits' | null;

function dotOf(entries: readonly Entry[]): Dot {
  if (entries.some((e) => e.group === 'problems' && !e.quiet)) return 'problem';
  // The administrator's entries wait as Waiting ones do, but for the count of who has not accepted the terms, which simply stays.
  if (entries.some((e) => e.group === 'waiting' || (e.group === 'new' && e.unread) || (e.group === 'admin' && e.kind !== 'admin-terms'))) return 'waits';
  return null;
}

/** A time as the clock today, null on another day or ahead. */
function clockToday(at: string, now: number): string | null {
  const time = Date.parse(at);
  return new Date(now).toDateString() === new Date(time).toDateString() && time <= now ? formatDate(time, { hour: '2-digit', minute: '2-digit' }) : null;
}

/** An entry's time: the clock today, else how long ago or ahead. */
function timeText(at: string, now: number): string {
  return Number.isFinite(Date.parse(at)) ? (clockToday(at, now) ?? relativeTime(at, now)) : '';
}

/** A time within a sentence ("since 09:00"): the clock today, else the day with it. */
function clockOrDay(at: string, now: number): string {
  return clockToday(at, now) ?? fullTime(at);
}

/** How long a New entry is in view before it counts as seen. */
const SEEN_AFTER_MS = 1000;

/**
 * The bell, the bar's second button, and the panel it opens. Without accounts it lists only what the
 * page knows: the hub keeps no notices there. A tile's mark opens it too (`noticesAsked`), and so does
 * the address `/?notices`, which a notification on a device leads to (crates/channels/src/waiting.rs). The
 * dialogs its buttons open stay when it closes.
 */
export function NoticesBell({ board, state, client }: { board: BoardResponse; state: ClientState; client: BoardClient }) {
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<PanelDialog | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const now = useNow();
  const ctx: Context = { board, state, client, now, openDialog: setDialog, asking: useAskingTiles(), signingIn: useSignIn().login !== null };
  const entries = entriesOf(ctx);
  const dot = dotOf(entries);
  // A tile's mark asks for the panel; the count it had when this bar came is no ask.
  const asked = useRef(state.noticesAsked);
  useEffect(() => {
    if (state.noticesAsked === asked.current) return;
    asked.current = state.noticesAsked;
    setOpen(true);
  }, [state.noticesAsked]);
  const search = useSearch();
  useEffect(() => {
    const params = new URLSearchParams(search);
    if (!params.has('notices')) return;
    // Opened once: a reload, or Back, does not open it again.
    params.delete('notices');
    replaceSearch(params.size > 0 ? `?${params}` : '');
    setOpen(true);
  }, [search]);
  useEffect(() => {
    if (open) void client.loadNotices();
  }, [open, client]);
  const close = useCallback((back: boolean) => {
    setOpen(false);
    if (back) button.current?.focus();
  }, []);
  // How many things wait for the person, as the hub counts them: a number on the bell while it is above
  // zero (the same as on the icon on a home screen), the dot otherwise.
  const waiting = board.mode === 'server' ? state.noticesWaiting : 0;
  const label =
    dot === 'problem'
      ? t('Notifications: a problem')
      : waiting > 0
        ? t('Notifications: {n} thing waits for you|Notifications: {n} things wait for you', { n: waiting })
        : dot === 'waits'
          ? t('Notifications: something waits for you')
          : t('Notifications');
  return (
    <div className="notices">
      <button
        ref={button}
        type="button"
        className="button notices-button"
        aria-label={label}
        title={t('Notifications')}
        aria-expanded={open}
        aria-haspopup="dialog"
        data-testid="notices-button"
        data-dot={dot ?? undefined}
        onClick={() => (open ? close(false) : setOpen(true))}
      >
        <BellIcon size={16} />
        {waiting > 0 ? (
          <span className="bar-count" data-dot={dot ?? undefined} aria-hidden="true" data-testid="notices-count">
            {waiting > 99 ? '99+' : waiting}
          </span>
        ) : (
          dot && <span className="bar-dot" data-dot={dot} aria-hidden="true" data-testid="notices-dot" />
        )}
      </button>
      {open && <NoticesPanel entries={entries} loaded={board.mode !== 'server' || state.notices !== null} now={now} client={client} onClose={close} />}
      {dialog?.kind === 'tile-run' && (
        <TileRunDialog client={client} connectorId={dialog.connectorId} connector={dialog.connector} widget={dialog.widget} title={dialog.title} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'update' && <TileUpdateWindow widget={dialog.widget} title={dialog.title} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'playbook' && <PlaybookDialog widget={dialog.widget} title={dialog.title} client={client} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'asks' && <AsksDialog client={client} dataKey={dialog.widget} title={dialog.title} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'stop-asks' && <StopAsksDialog client={client} ask={dialog.ask} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'prepared-ask' && <PreparedAskWindow client={client} prepared={dialog.prepared} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'notes-of' && <NotesOfDialog owner={dialog.owner.handle} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'no-notes' && <NoNotesDialog owner={dialog.owner} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'history' && (
        <WidgetHistoryDialog
          name={dialog.widget}
          title={dialog.title}
          client={client}
          online={canReach(board.workspace)}
          onClose={() => setDialog(null)}
          contents={hasOwnPage(board.widgets[dialog.widget]?.manifest)}
        />
      )}
      {dialog?.kind === 'proposed' && <ProposedLook id={dialog.id} client={client} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'terms' && <TermsDialog onClose={() => setDialog(null)} />}
      {dialog?.kind === 'shared-folder' && (
        <SharedFolderDialog owner={dialog.owner} tiles={dialog.tiles} name={dialog.name} board={board} state={state} client={client} onClose={() => setDialog(null)} />
      )}
    </div>
  );
}

/**
 * The panel. The focus goes into it when it opens; Escape closes it and the focus goes back to the
 * bell, and so does its back arrow on a phone; a press outside closes it. The New entries that were
 * in view for a moment while it was open are marked seen when it closes.
 */
function NoticesPanel({ entries, loaded, now, client, onClose }: { entries: Entry[]; loaded: boolean; now: number; client: BoardClient; onClose: (back: boolean) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const seen = useSeen(ref, client);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);
  // Clear all puts away what the panel shows that can go: an entry that came meanwhile is not cleared unseen.
  const canGo = entries.filter((e) => e.dismiss !== null).map((e) => e.key);
  const clearAll = async () => {
    setClearing(true);
    setClearError(null);
    try {
      await client.clearNotices(canGo);
    } catch (failure) {
      setClearError(errorSentence(failure));
    } finally {
      setClearing(false);
    }
  };
  useEffect(() => {
    ref.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      onClose(true);
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Element;
      if (ref.current?.contains(target) || target.closest?.('.notices-button, dialog')) return;
      onClose(false);
    };
    // Before the open chat's own Escape (Chat.tsx), which would close the chat with the panel.
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointer);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointer);
    };
  }, [onClose]);
  const groups = (['waiting', 'problems', 'new', 'admin'] as const).map((group) => ({ group, entries: entries.filter((e) => e.group === group) })).filter((g) => g.entries.length > 0);
  return (
    <div className="notices-panel" role="dialog" aria-labelledby={titleId} tabIndex={-1} ref={ref} data-testid="notices-panel">
      <header className="notices-head">
        <button type="button" className="notices-back" aria-label={t('Back')} onClick={() => onClose(true)}>
          <BackIcon size={18} />
        </button>
        <h2 id={titleId}>{t('Notifications')}</h2>
        {canGo.length > 0 && (
          <button type="button" className="notices-clear" disabled={clearing} onClick={() => void clearAll()} data-testid="notices-clear">
            {clearing && <SpinnerIcon size={12} />}
            {t('Clear all')}
          </button>
        )}
      </header>
      {clearError && (
        <p className="form-error notices-clear-error" role="alert">
          {clearError}
        </p>
      )}
      {!loaded && entries.length === 0 ? (
        <LoadingRows />
      ) : groups.length === 0 ? (
        <p className="notices-empty" data-testid="notices-empty">
          {t('Nothing new. Nothing waits for you.')}
        </p>
      ) : (
        groups.map(({ group, entries: shown }) => (
          <section key={group} className="notices-group" data-group={group} aria-label={GROUP_TITLES[group]()}>
            <h3 className="notices-group-title">{GROUP_TITLES[group]()}</h3>
            <ul className="notices-list">
              {shown.map((entry) => (
                <NoticeItem key={entry.key} entry={entry} now={now} client={client} observe={seen} onLeave={() => onClose(false)} />
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}

/**
 * The unread New entries in view for SEEN_AFTER_MS while the panel is open, marked seen when it
 * closes: their dots stay while the person reads them, and the next open shows them read.
 */
function useSeen(panel: React.RefObject<HTMLElement | null>, client: BoardClient): (element: HTMLElement | null) => void {
  const keys = useRef(new Set<string>());
  const timers = useRef(new Map<Element, number>());
  const observer = useRef<IntersectionObserver | null>(null);
  useEffect(() => {
    const shownSince = timers.current;
    observer.current = new IntersectionObserver(
      (changes) => {
        for (const change of changes) {
          const key = (change.target as HTMLElement).dataset.key;
          if (!key) continue;
          if (change.isIntersecting) {
            if (!shownSince.has(change.target)) shownSince.set(change.target, window.setTimeout(() => keys.current.add(key), SEEN_AFTER_MS));
          } else {
            window.clearTimeout(shownSince.get(change.target));
            shownSince.delete(change.target);
          }
        }
      },
      { root: panel.current, threshold: 0.6 },
    );
    // The entries rendered with the panel came before the observer.
    for (const element of panel.current?.querySelectorAll('.notice[data-unread]') ?? []) observer.current.observe(element);
    const seenKeys = keys.current;
    return () => {
      observer.current?.disconnect();
      for (const timer of shownSince.values()) window.clearTimeout(timer);
      shownSince.clear();
      if (seenKeys.size > 0) void client.markNoticesSeen([...seenKeys]).catch(() => {});
    };
  }, [panel, client]);
  return useCallback((element: HTMLElement | null) => {
    if (element) observer.current?.observe(element);
  }, []);
}

function NoticeItem({ entry, now, client, observe, onLeave }: { entry: Entry; now: number; client: BoardClient; observe: (element: HTMLElement | null) => void; onLeave: () => void }) {
  const { busy, error, run } = useAction(entry.kind.startsWith('job') ? jobErrorText : errorSentence);
  const titleId = useId();
  const marked = entry.group === 'problems' ? (entry.quiet ? null : 'problem') : entry.group === 'waiting' || entry.unread ? 'waits' : null;
  return (
    <li
      className="notice"
      ref={entry.unread ? observe : undefined}
      data-key={entry.key}
      data-kind={entry.kind}
      data-unread={entry.unread ? '' : undefined}
      aria-labelledby={titleId}
      data-testid="notice"
    >
      <span className="notice-dot" data-dot={marked ?? undefined} aria-hidden="true" />
      <div className="notice-text">
        <p className="notice-title" id={titleId} title={entry.title}>
          {entry.unread && <span className="sr-only">{t('Unread:')} </span>}
          {entry.title}
        </p>
        {entry.sentence && <p className={entry.proposed ? 'notice-sentence notice-whole' : 'notice-sentence'}>{entry.sentence}</p>}
        {entry.quote && <p className="notice-sentence notice-quote">{entry.quote}</p>}
        {entry.proposed && (
          <div className="notice-proposed" data-proposed={entry.proposed.made.id} data-stands={entry.proposed.made.state}>
            <ProposedThings made={entry.proposed.made} />
            <ProposedAnswers
              made={entry.proposed.made}
              title={entry.proposed.title}
              client={client}
              onLook={entry.proposed.onLook}
              // The chat opens on the request to read it again: on the board, where the chat is.
              onDone={(what) => what === 'again' && (onLeave(), navigate('/'))}
            />
          </div>
        )}
        {entry.ask && <AskAnswers ask={entry.ask} disabled={busy !== null} busy={busy} onAnswer={(answer) => void run(() => client.answerAsk(entry.ask!.id, answer), `answer:${answer}`)} />}
        {(entry.action || entry.also) && (
          <div className="notice-actions">
            {[entry.action, entry.also].map(
              (action, i) =>
                action && (
                  <button
                    key={i}
                    type="button"
                    className={entry.ask ? 'link-button notice-action' : entry.group === 'waiting' ? 'button button-small button-primary notice-action' : 'button button-small notice-action'}
                    disabled={busy !== null || action.disabled}
                    onClick={() => {
                      if (action.stays) void run(action.run, 'action');
                      else {
                        onLeave();
                        void action.run();
                      }
                    }}
                  >
                    {busy === 'action' && action.stays && <SpinnerIcon size={12} />}
                    {action.label}
                  </button>
                ),
            )}
          </div>
        )}
        {error && (
          <p className="form-error notice-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="notice-side">
        {entry.at && (
          <time className="notice-time" dateTime={entry.at} title={fullTime(entry.at)}>
            {timeText(entry.at, now)}
          </time>
        )}
        {entry.dismiss && (
          <button
            type="button"
            className="icon-button notice-dismiss"
            aria-label={entry.dismiss.name}
            title={entry.dismiss.label}
            disabled={busy !== null}
            onClick={() => void run(entry.dismiss!.run, 'dismiss')}
          >
            {busy === 'dismiss' ? <SpinnerIcon size={11} /> : <CloseIcon size={11} />}
          </button>
        )}
      </div>
    </li>
  );
}
