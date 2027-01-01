// The bell in the bar and the list it opens: one place for what waits for the person, what is broken, what is new, and for
// an administrator what the server asks of them. The hub lists the entries with the facts of each kind; whoever knows a
// kind gives its words (page/notices/), and the problems that only the page knows. Titles from tiles, people and the
// gallery, and a routine's words, are strangers' text: they are shown as text, never as markup.

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { BellIcon } from '../parts/icons.tsx';
import { replaceSearch, searchWith, useNow, useSearch } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import type { NoticeWords, OpensWindow, PageProblem } from '../parts/notice.ts';
import { useKept, type NoticeEntry } from '../server/index.ts';
import { dotOf, entryOf, entryOfPage, GROUPS, type Dot, type Entry } from './notice-entries.ts';
import { notices } from './notices.ts';
import { NoticesPanel } from './NoticesPanel.tsx';
import { useSurroundings } from './surroundings.ts';

interface Props {
  /** The words of one of the hub's entries; null for one that shows elsewhere on the page. */
  wordsOf: (entry: NoticeEntry, opens: OpensWindow) => NoticeWords | null;
  problems: (opens: OpensWindow) => readonly PageProblem[];
}

/**
 * The bar's second button. Without accounts the list has only what the page knows: the hub keeps no notices there. The
 * address `?notices` opens it too, to which a tile's mark leads and a notification on a device
 * (crates/channels/src/waiting.rs). The windows that its buttons open stay when it closes.
 */
export function NoticesBell({ wordsOf, problems }: Props) {
  const hasAccounts = useSurroundings().account !== null;
  const { value: list } = useKept(notices);
  const [open, setOpen] = useState(false);
  const [window, setWindow] = useState<{ of: Parameters<OpensWindow>[0] } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const now = useNow();
  useOpenedByAddress(setOpen);
  useEffect(() => {
    if (open && hasAccounts) void notices.load();
  }, [open, hasAccounts]);
  const close = useCallback((back: boolean) => {
    setOpen(false);
    if (back) button.current?.focus();
  }, []);

  const opens: OpensWindow = (of) => setWindow({ of });
  const ofHub = (list?.notices ?? []).map((entry) => entryOf(entry, wordsOf(entry, opens))).filter((entry) => entry !== null);
  const ofPage = problems(opens).filter(({ key }) => !list?.pageDismissed.includes(key)).map((problem) => entryOfPage(problem, hasAccounts));
  const entries: Entry[] = GROUPS.flatMap((group) => [...ofHub, ...ofPage].filter((entry) => entry.group === group));
  const dot = dotOf(entries);
  // As the hub counts them, and as the icon on a home screen has them.
  const waiting = list?.waiting ?? 0;
  return (
    <div className="notices">
      <button
        ref={button}
        type="button"
        className="button notices-button"
        aria-label={labelOf(dot, waiting)}
        title={t('Notifications')}
        aria-expanded={open}
        aria-haspopup="dialog"
        data-testid="notices-button"
        data-dot={dot ?? undefined}
        onClick={() => (open ? close(false) : setOpen(true))}
      >
        <BellIcon size={16} />
        <Mark dot={dot} waiting={waiting} />
      </button>
      {open && <NoticesPanel entries={entries} isLoaded={!hasAccounts || list !== null} now={now} onClose={close} />}
      {window?.of(() => setWindow(null))}
    </div>
  );
}

function labelOf(dot: Dot, waiting: number): string {
  if (dot === 'problem') return t('Notifications: a problem');
  if (waiting > 0) return t('Notifications: {n} thing needs your answer|Notifications: {n} things need your answer', { n: waiting });
  return dot === 'waits' ? t('Notifications: something needs your answer') : t('Notifications');
}

/** A number while something waits for the person, otherwise a dot where there is anything to see. */
function Mark({ dot, waiting }: { dot: Dot; waiting: number }): ReactNode {
  if (waiting > 0) {
    return (
      <span className="bar-count" data-dot={dot ?? undefined} aria-hidden="true" data-testid="notices-count">
        {waiting > 99 ? '99+' : waiting}
      </span>
    );
  }
  return dot && <span className="bar-dot" data-dot={dot} aria-hidden="true" data-testid="notices-dot" />;
}

function useOpenedByAddress(setOpen: (open: true) => void): void {
  const search = useSearch();
  useEffect(() => {
    const without = searchWith('notices', null, search);
    if (without === search) return;
    // Opened once: a reload, or Back, does not open it again.
    replaceSearch(without);
    setOpen(true);
  }, [search, setOpen]);
}
