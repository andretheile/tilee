// The problems that only the page knows: in the files of the board and its tiles, a tile that stopped or ran into an
// error, a refresh that did not run. Each key names the occurrence (the file and its problem's words, the tile and its
// error's words, the refresh's run), so that one put away shows again when it is another.

import { takeOffBoard } from '../../board/index.ts';
import { t } from '../../i18n/index.ts';
import { saidText } from '../../i18n/said.ts';
import type { NoticeAction, PageProblem } from '../../parts/notice.ts';
import { settingsPlace } from '../../words/settings-place.ts';
import type { BoardResponse } from '../../server/index.ts';
import { hasPinnedWidget, lacksInternet, parseWidgetRef } from '../../shared/index.ts';
import { endedSentence, endedText, putAway, tileNameOutside } from '../../tile/index.ts';
import { askBuilder, openSettings, showTile, tileTitle, type Around } from './words.ts';

type FileProblem = BoardResponse['problems'][number];

/** The codes of a board file that could not be read at all: missing, no file, no JSON object. */
const UNREADABLE = new Set(['problem.file_missing', 'problem.not_a_file', 'problem.invalid_json', 'problem.not_object', 'problem.theme_missing', 'problem.theme_not_object']);

/** One without a code is the system's own reason why the file could not be read. */
const isUnreadable = ({ messageSaid, level }: FileProblem): boolean => (messageSaid ? UNREADABLE.has(messageSaid.code) : level === 'error');

/** The tile whose folder a file is in, if any. */
const tileOfFile = (file: string): string | null => /^widgets\/([^/]+)(\/|$)/.exec(file)?.[1] ?? null;

/** A short mark of a text (FNV-1a), so that a key names a problem's words without carrying them. */
function markOf(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(36);
}

const occurrenceOf = ({ file, message }: FileProblem): string => `${file}\n${message}`;
const keyOf = (occurrence: string): string => `page:problem:${markOf(occurrence)}`;

const show = ({ board }: Around, tile: string): NoticeAction => ({ label: t('Show'), run: () => showTile(board, tile) });
/** The one thing to do about a broken file: the builder's chat on the board, with the request in its input. */
const fix = (around: Around, request: string): NoticeAction | null => askBuilder(around, t('Ask the builder to fix it'), request);

/** The board's own two files: one entry each, whatever their problems. */
function ofBoardFile(problem: FileProblem, around: Around): PageProblem {
  const key = keyOf(occurrenceOf(problem));
  if (problem.file === 'board.json') {
    return {
      key,
      title: t('Your board won’t open'),
      sentence: t('It can’t show any tiles until this is fixed.'),
      action: fix(around, t('My board won’t open: board.json is missing or broken. Fix it so my tiles show again.')),
    };
  }
  return {
    key,
    title: t('Your board’s look won’t load'),
    sentence: t('You’ll see the standard look until you choose another one in {place}.', { place: settingsPlace('look') }),
    action: { label: t('Choose a look'), run: () => openSettings('look') },
  };
}

/** A tile that cannot be shown: one entry for all its files, in the person's words; the files and the parser's words are the builder's. */
function ofBrokenTile(name: string, problems: readonly FileProblem[], around: Around): PageProblem {
  return {
    key: keyOf(problems.map(occurrenceOf).join('\n')),
    title: t('“{tile}” can’t be shown', { tile: tileNameOutside(around.board, name, name) }),
    sentence: t('One of its files is broken.'),
    action: fix(around, t('The tile {name} can’t be shown because one of its files is broken. Fix it so the tile shows again.', { name })),
  };
}

/** A tile of another account that is not shared any more: who stopped, by its last title, never its reference. */
function ofEndedShare(key: string, ref: string, { board }: Around): PageProblem {
  const ended = board.ended?.[ref];
  const isOnBoard = (board.view ?? 'draft') === 'draft' && hasPinnedWidget(board.board.pinned, ref);
  return {
    key,
    title: ended ? endedSentence(ended) : t('A tile on your board isn’t shared with you'),
    sentence: null,
    action: isOnBoard ? { label: t('Take it off my board'), run: () => void takeOffBoard(ref).catch(() => {}) } : null,
  };
}

function ofFile(problem: FileProblem, around: Around): PageProblem {
  const { board } = around;
  const { file, message, messageSaid } = problem;
  const key = keyOf(occurrenceOf(problem));
  const ref = String(messageSaid?.values?.ref ?? '');
  // One from another server that has not come: nothing for the person to do.
  const waits = messageSaid?.code === 'problem.server_waits' ? board.ended?.[ref] : undefined;
  if (waits) return { key, title: endedSentence(waits), sentence: endedText(waits), action: null, isQuiet: true };
  if (messageSaid?.code === 'problem.not_shared' && ref) return ofEndedShare(key, ref, around);
  const widget = tileOfFile(file);
  return {
    key,
    title: widget ? t('Something’s wrong in “{tile}”', { tile: tileTitle(board, { widget, title: null }) }) : t('Something’s wrong in {file}', { file }),
    // The hub's or the runner's sentence in the page's language.
    sentence: saidText(message, messageSaid),
    action: widget === null ? null : show(around, widget),
  };
}

function inFiles(around: Around): PageProblem[] {
  const { board } = around;
  const out: PageProblem[] = [];
  const ownFiles = new Set<string>();
  const broken = new Map<string, FileProblem[]>();
  for (const problem of board.problems) {
    // The workspace has never connected: the board, the First steps card and the bar say how far it is.
    if (problem.messageSaid?.code === 'problem.no_snapshot') continue;
    const widget = tileOfFile(problem.file);
    if (widget && !board.widgets[widget]) {
      broken.set(widget, [...(broken.get(widget) ?? []), problem]);
    } else if ((problem.file === 'board.json' || problem.file === 'theme.json') && isUnreadable(problem)) {
      if (!ownFiles.has(problem.file)) out.push(ofBoardFile(problem, around));
      ownFiles.add(problem.file);
    } else {
      out.push(ofFile(problem, around));
    }
  }
  return [...out, ...[...broken].map(([widget, problems]) => ofBrokenTile(widget, problems, around))];
}

function ofRunningTiles(around: Around): PageProblem[] {
  return Object.entries(around.troubles).map(([widget, { stopped, message }]) => {
    const tile = tileTitle(around.board, { widget, title: null });
    return {
      key: `page:${stopped ? 'stopped' : 'error'}:${markOf(`${widget}\n${message}`)}`,
      title: stopped ? t('{tile} stopped', { tile }) : t('{tile} ran into a problem', { tile }),
      sentence: message,
      action: show(around, widget),
    };
  });
}

function ofRefreshes(around: Around): PageProblem[] {
  return around.tasks.flatMap(({ id, type, status, widget, message, messageSaid }) => {
    // Without internet the hub's own entry says it for all of them.
    if (type !== 'refresh' || status !== 'failed' || !widget || parseWidgetRef(widget) || lacksInternet({ messageSaid })) return [];
    return {
      key: `page:refresh:${id}`,
      title: t('The refresh of {tile} didn’t run', { tile: tileTitle(around.board, { widget, title: null }) }),
      // Why it did not run: the runner's sentence in the page's language.
      sentence: message ? saidText(message, messageSaid) : null,
      action: show(around, widget),
      // It goes from its tile too, whose strip sent the person here.
      gone: () => putAway(id),
    };
  });
}

export const pageProblems = (around: Around): PageProblem[] => [...inFiles(around), ...ofRunningTiles(around), ...ofRefreshes(around)];
