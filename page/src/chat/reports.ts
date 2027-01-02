// A routine's report that waits unread: the Chat button shows its dot until the chat in which it stands is opened. Only
// this browser knows it: it keeps, per account, the conversations holding a report not yet shown here, and when each
// conversation was last shown here. The key holds a hash of the handle (marks.ts), so that the storage names nobody.

import { accountMark } from '../parts/account-mark.ts';
import { held } from '../parts/held.ts';
import type { Conversation } from '../server/index.ts';
import { shownBoard } from './around.ts';
import { shown } from './shown.ts';

type Times = Readonly<Record<Conversation, string>>;

interface Kept {
  /** Each conversation with a report not shown in this browser: the report's time. */
  reports: Times;
  /** When each conversation was last shown in this browser. */
  seen: Times;
}

const NONE: Kept = { reports: {}, seen: {} };

/** What waits unread now, of the conversations that there are. */
export const reports = held<Times>({});

/** Whose reports these are, by their handle. */
const reader = held<string | null>(null);
let kept = NONE;

const keyOf = (handle: string): string => `tilee.chat-reports:${accountMark(handle)}`;

function times(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}

/** Nothing without storage or with a broken entry. */
function read(handle: string): Kept {
  try {
    const found = JSON.parse(window.localStorage.getItem(keyOf(handle)) ?? 'null') as Partial<Kept> | null;
    return found ? { reports: times(found.reports), seen: times(found.seen) } : NONE;
  } catch {
    return NONE;
  }
}

function keep(next: Kept): void {
  const handle = reader.get();
  if (handle === null) return;
  kept = next;
  reports.set(next.reports);
  try {
    window.localStorage.setItem(keyOf(handle), JSON.stringify(next));
  } catch {
    // No storage: the dot holds for this page only.
  }
}

function take(handle: string): void {
  reader.set(handle);
  kept = read(handle);
  reports.set(kept.reports);
}

/** A conversation was shown: its report is read. */
function readReport(conversation: Conversation): void {
  const { [conversation]: _, ...others } = kept.reports;
  keep({ reports: others, seen: { ...kept.seen, [conversation]: new Date().toISOString() } });
}

/** A routine's report arrived in a conversation: unread unless the open chat shows it. */
export function noteReport(conversation: Conversation, at: string): void {
  const { isOpen, tab } = shown.get();
  if (isOpen && tab === conversation) readReport(conversation);
  else keep({ ...kept, reports: { ...kept.reports, [conversation]: at } });
}

// The open chat shows another conversation, or opened on one.
let shows: Conversation | null = null;
shown.subscribe(() => {
  const { isOpen, tab } = shown.get();
  const now = isOpen ? tab : null;
  if (now === shows) return;
  shows = now;
  if (now !== null) readReport(now);
});

// The board is there: the account's reports as this browser keeps them. A day's order that the arranging routine sent
// after the board's conversation was last shown here came with its report there: that report is unread too, also when it
// came while no page was open.
shownBoard.subscribe(() => {
  const board = shownBoard.get();
  if (board?.mode !== 'server' || !board.user) return;
  if (reader.get() !== board.user) take(board.user);
  const arranged = board.arranged?.at;
  if (arranged && arranged > (kept.seen.assistant ?? '') && arranged > (kept.reports.assistant ?? '')) noteReport('assistant', arranged);
});

// Another tab of this browser showed a report, or got one: the dot follows it.
window.addEventListener('storage', (event) => {
  const handle = reader.get();
  if (handle !== null && event.key === keyOf(handle)) take(handle);
});
