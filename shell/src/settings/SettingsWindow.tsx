// The settings window: every entry this session is offered, always listed on the left under its
// heading, with a search over them; the chosen entry on the right. Each entry has an address,
// `/settings/<entry>` (settings-place.ts); the board opens the window at the entry its address
// names, choosing an entry changes the address in place, and the browser's back closes it. At a
// phone's width the window fills the screen: the list first, and an entry over it with a way back.
//
// What is switched or chosen is saved at once, so nothing here says "Done". Only something typed waits
// for its own button: whatever would leave it, asks first, at the window's foot (unsaved.tsx).

import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentType, type RefObject } from 'react';
import { WithHint } from '../components/Hint.tsx';
import { BackIcon, CloseIcon } from '../components/icons.tsx';
import { SettingsShellContext } from '../components/settings-foot.tsx';
import { identities, useAccount } from '../entry/index.ts';
import { focusByPage } from '../focus.ts';
import { loadPage, navigate } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { kept, useKept, useSigninOptions, type BoardResponse } from '../server/index.ts';
import { entryName, isLeaving, type LeavingEntry, type SettingsEntry, type SettingsFocus, type ShownEntry } from '../settings-place.ts';
import { useWindow } from '../windows.ts';
import { entryLead } from './entries.ts';
import { EntryList, useEntryList, type EntriesListed } from './EntryList.tsx';
import { hereWith, type Here } from './offered.ts';
import { UnsavedQuestion, useUnsavedForms } from './unsaved.tsx';

/** The width at which the window fills the screen and shows the list or an entry, not both. */
const PHONE = '(max-width: 720px)';

function subscribePhone(callback: () => void): () => void {
  const query = window.matchMedia(PHONE);
  query.addEventListener('change', callback);
  return () => query.removeEventListener('change', callback);
}

function usePhone(): boolean {
  return useSyncExternalStore(subscribePhone, () => window.matchMedia(PHONE).matches);
}

/** What decides the entries and what they say, shown again with each change of it. */
function useHere(board: BoardResponse): Here {
  const server = board.mode === 'server';
  // Whether "Your name in tiles" has anything to show.
  const [answers, askStops] = [kept('GET /api/me/people'), kept('GET /api/me/ask-stops')];
  useKept(answers);
  useKept(askStops);
  useEffect(() => {
    if (!server) return;
    void answers.load();
    void askStops.load();
  }, [server]);
  useKept(identities);
  // The lead of Routines names their time zone, and the one of Projects how many there may be.
  useKept(kept('GET /api/routines'));
  useKept(kept('GET /api/projects'));
  return hereWith(board, useAccount(), useSigninOptions());
}

/** Whether a key press goes into something that takes text, where `/` is a character. */
function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return target instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'range', 'color', 'file'].includes(target.type);
}

/** Goes to an entry with a page of its own. */
function goOut(entry: LeavingEntry, user: string): void {
  if (entry === 'lists') return navigate('/lists', { replace: true });
  // A page has a policy of its own: it opens with a full load, and the browser's back leads to the board.
  window.history.replaceState(null, '', '/');
  loadPage(`/${user}`);
}

interface OpenedProps {
  dialog: RefObject<HTMLDialogElement | null>;
  content: RefObject<HTMLElement | null>;
  list: EntriesListed;
  /** The entry on the right. */
  entry: ShownEntry | null;
  /** It is not known yet whether there is the entry that the address names. */
  waiting: boolean;
  /** The list is not shown: the focus begins at the content. */
  atContent: boolean;
}

/**
 * Opens the window and puts the focus where the person goes on: at the list's entry, or at the content where the list is
 * not shown. What this answers says where it goes after the next step.
 */
function useOpened({ dialog, content, list, entry, waiting, atContent }: OpenedProps): (next: 'content' | SettingsEntry | null) => void {
  const focused = useRef(false);
  useLayoutEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
    if (focused.current || waiting) return;
    focused.current = true;
    if (atContent) return content.current?.focus();
    // The page chose it: its ring only for a person who came by a key.
    const link = list.linkOf(list.stopWith(entry));
    if (link) focusByPage(link);
  });
  useWindow(dialog);
  // After an entry is chosen with the keyboard (or at a phone's width), the focus goes to its content;
  // back at the list, to the entry it came from.
  const then = useRef<'content' | SettingsEntry | null>(null);
  useEffect(() => {
    const next = then.current;
    then.current = null;
    if (next !== null) (next === 'content' ? content.current : list.linkOf(next))?.focus();
  });
  return (next) => void (then.current = next);
}

interface ContentProps {
  /** What of the entry to show first. */
  focus: SettingsFocus;
  /** Goes on to another entry. */
  onOpen: (entry: ShownEntry) => void;
  /** The title over the content, in place of the entry's own; null for that one. */
  onTitle: (title: string | null) => void;
  /** Closes the settings, over the First steps card. */
  onFirstSteps: () => void;
}

/** What stands in each entry: another area's, which the page puts here (page/settings.tsx). */
export type SettingsContents = Readonly<Record<ShownEntry, ComponentType<ContentProps>>>;

export interface SettingsWindowProps {
  contents: SettingsContents;
  board: BoardResponse;
  /** The entry the address names, or null for none in particular. */
  asked: ShownEntry | null;
  focus: SettingsFocus;
  /** Changes the address to another entry, or to none (the list, at a phone's width). */
  onChoose: (entry: ShownEntry | null) => void;
  onClose: () => void;
  /** Shows the First steps card, from Your AI without a workspace. */
  onFirstSteps: () => void;
  /** It takes the place of its own frame (SettingsWaits.tsx), and stands there without coming in again. */
  still: boolean;
}

export function SettingsWindow({ contents, board, asked, focus, onChoose, onClose, onFirstSteps, still }: SettingsWindowProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const ids = { side: useId(), title: useId() };
  const phone = usePhone();
  const here = useHere(board);
  const list = useEntryList(here, asked);
  const typed = useUnsavedForms();
  const user = board.user ?? '';

  // Some entries depend on what the server offers, which comes a moment after the board: until then
  // an entry the address names waits for them, on an empty right side.
  const offered = asked !== null && list.shown.includes(asked);
  const waiting = asked !== null && !offered && here.options === null;
  const current = offered ? asked : null;
  const entry = current ?? (phone || waiting ? null : (list.shown[0] ?? null));
  const view = phone && current === null ? 'list' : 'entry';
  // An address that names an entry this session is not offered opens the window at none.
  useEffect(() => {
    if (asked !== null && !offered && !waiting) onChoose(null);
  });

  const focusThen = useOpened({ dialog: ref, content: contentRef, list, entry, waiting, atContent: phone && view === 'entry' });

  const close = () => typed.leave(onClose);
  const open = (each: SettingsEntry, keyboard: boolean) => {
    if (isLeaving(each)) return typed.leave(() => goOut(each, user));
    const go = () => {
      list.moveTo(null);
      if (keyboard || phone) focusThen('content');
      if (each !== current) onChoose(each);
    };
    if (each === entry) go();
    else typed.leave(go);
  };
  const back = () =>
    typed.leave(() => {
      focusThen(current);
      onChoose(null);
    });

  return (
    <dialog
      ref={ref}
      className="dialog settings-dialog"
      aria-labelledby={view === 'entry' && entry ? ids.title : ids.side}
      data-view={view}
      data-still={still ? '' : undefined}
      onClose={onClose}
      onCancel={(event) => {
        // Escape: a search with text in it is cleared first; at a phone's width an entry goes back to the list.
        event.preventDefault();
        if (typed.asked) typed.asked.keep();
        else if (document.activeElement === list.box.current && list.query) list.search('');
        else if (phone && current !== null) back();
        else close();
      }}
      onClick={(event) => {
        if (event.target === ref.current) close();
      }}
      onKeyDown={(event) => {
        if (event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey && !typing(event.target)) {
          event.preventDefault();
          list.box.current?.focus();
        }
      }}
    >
      <div className="dialog-body settings-shell">
        <div className="settings-side">
          <header className="settings-side-head">
            <h2 id={ids.side}>{t('Settings')}</h2>
            <button type="button" className="icon-button settings-side-close" aria-label={t('Close')} onClick={close}>
              <CloseIcon size={14} />
            </button>
          </header>
          <EntryList list={list} here={here} user={user} chosen={entry} marked={view === 'entry'} onOpen={open} />
        </div>
        <SettingsShellContext value={typed.shell}>
          <Entry Content={entry && contents[entry]} entry={entry} here={here} focus={focus} contentRef={contentRef} titleId={ids.title} onBack={phone ? back : undefined} onClose={close} onOpen={(each) => open(each, false)} onFirstSteps={onFirstSteps}>
            {/* A form's own buttons (components/settings-foot.tsx); empty, it takes no room. */}
            <footer className="dialog-foot" ref={typed.setFoot} hidden={typed.asked !== null} />
            {typed.asked && <UnsavedQuestion onKeep={typed.asked.keep} onDiscard={typed.asked.discard} />}
          </Entry>
        </SettingsShellContext>
      </div>
    </dialog>
  );
}

interface EntryProps {
  Content: ComponentType<ContentProps> | null;
  entry: ShownEntry | null;
  here: Here;
  focus: SettingsFocus;
  contentRef: React.Ref<HTMLDivElement>;
  titleId: string;
  /** Back to the list, at a phone's width. */
  onBack?: () => void;
  onClose: () => void;
  onOpen: (entry: ShownEntry) => void;
  onFirstSteps: () => void;
  /** The window's foot. */
  children: React.ReactNode;
}

/** The chosen entry on the right: its title, and what the area it is of shows there. */
function Entry({ Content, entry, here, focus, contentRef, titleId, onBack, onClose, onOpen, onFirstSteps, children }: EntryProps) {
  // The title of Routines while a routine is made or changed.
  const [override, setOverride] = useState<string | null>(null);
  const shown = entry === 'routines' ? override : null;
  const title = entry === null ? '' : (shown ?? entryName(entry, here));
  return (
    <div className="settings-main">
      <header className="dialog-head">
        {onBack && (
          <button type="button" className="icon-button settings-back" aria-label={t('Back to the settings')} onClick={onBack}>
            <BackIcon size={14} />
          </button>
        )}
        <WithHint about={title} hint={entry && !override && entryLead(entry, here)}>
          <h2 id={titleId}>{title}</h2>
        </WithHint>
        <button type="button" className="icon-button" aria-label={t('Close')} onClick={onClose}>
          <CloseIcon size={14} />
        </button>
      </header>
      <div className="settings-content" ref={contentRef} tabIndex={-1}>
        {Content && <Content key={entry} focus={focus} onOpen={onOpen} onTitle={setOverride} onFirstSteps={onFirstSteps} />}
      </div>
      {children}
    </div>
  );
}
