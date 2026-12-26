// A routine's report that waits unread: the Chat button shows its dot until the chat in which it
// stands is opened (client.ts). Only this browser knows it: it keeps, per account, the conversations
// holding a report not yet shown here, and when each conversation was last shown here. The key holds a
// hash of the handle (marks.ts), so that the storage names nobody.

import { accountMark } from './parts/account-mark.ts';

export interface KeptReports {
  /** Each conversation with a report not shown in this browser: the report's time. */
  reports: Record<string, string>;
  /** When each conversation was last shown in this browser. */
  seen: Record<string, string>;
}

const NONE: KeptReports = { reports: {}, seen: {} };

/** The storage's key for an account. */
export function reportsKey(handle: string): string {
  return `tilee.chat-reports:${accountMark(handle)}`;
}

function times(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}

/** What this browser keeps for the account; nothing without storage or with a broken entry. */
export function readReports(handle: string): KeptReports {
  try {
    const kept = JSON.parse(window.localStorage.getItem(reportsKey(handle)) ?? 'null') as Partial<KeptReports> | null;
    return kept ? { reports: times(kept.reports), seen: times(kept.seen) } : NONE;
  } catch {
    return NONE;
  }
}

export function writeReports(handle: string, kept: KeptReports): void {
  try {
    window.localStorage.setItem(reportsKey(handle), JSON.stringify(kept));
  } catch {
    // No storage: the dot holds for this page only.
  }
}
