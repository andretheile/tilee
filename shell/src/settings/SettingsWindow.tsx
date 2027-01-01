// The settings window: every entry this session is offered, always listed on the left under its
// heading, with a search over them; the chosen entry on the right. Each entry has an address,
// `/settings/<entry>` (settings-place.ts), and so has each part of one (Part.tsx), which then comes into view; the board
// opens the window at what its address names, choosing an entry changes the address in place, and the browser's back
// closes it. At a phone's width the window fills the screen: the list first, and an entry over it with a way back.
//
// What is switched or chosen is saved at once, so nothing here says "Done". Only something typed waits
// for its own button: whatever would leave it, asks first, at the window's foot (unsaved.tsx).

import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentType, type RefObject } from 'react';
import { WithHint } from '../parts/Hint.tsx';
import { BackIcon, CloseIcon } from '../parts/icons.tsx';
import { SettingsShellContext } from '../parts/settings-foot.tsx';
import { identities } from '../entry/index.ts';
import { focusByPage } from '../parts/focus.ts';
import { t } from '../i18n/index.ts';
import { kept, useKept, type BoardResponse } from '../server/index.ts';
import { entryName, entryOf, isLeaving, type SettingsFocus, type SettingsSpot, type ShownEntry } from '../words/settings-place.ts';
import { spotLead } from './entries.ts';
import { EntryList, useEntryList, type EntriesListed } from './EntryList.tsx';
import { isOffered, useHereWith, type Here } from './offered.ts';
import { PartsContext } from './Part.tsx';
import type { Frame, FrameActs } from './SettingsFrame.tsx';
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
  useKept(identities);
  // The lead of Routines names their time zone, and the one of Projects how many there may be.
  useKept(kept('GET /api/routines'));
  useKept(kept('GET /api/projects'));
  return useHereWith(board);
}

/** Whether a key press goes into something that takes text, where `/` is a character. */
function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return target instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'range', 'color', 'file'].includes(target.type);
}

interface OpenedProps {
  content: RefObject<HTMLElement | null>;
  list: EntriesListed;
  /** What the right shows. */
  spot: SettingsSpot | null;
  /** It is not known yet whether there is what the address names. */
  waiting: boolean;
  /** The focus begins at the content: the list is not shown, or a part was asked for. */
  atContent: boolean;
}

/**
 * Puts the focus where the person goes on, once: at the list's entry, or at the content where the list is
 * not shown. What this answers says where it goes after the next step.
 */
function useOpened({ content, list, spot, waiting, atContent }: OpenedProps): (next: 'content' | SettingsSpot | null) => void {
  const focused = useRef(false);
  /** The part that was asked for, or else all there is. Its coming into view is its own matter (Part.tsx). */
  const focusContent = () => (content.current?.querySelector<HTMLElement>(`[data-part="${spot}"]`) ?? content.current)?.focus({ preventScroll: true });
  useLayoutEffect(() => {
    if (focused.current || waiting) return;
    focused.current = true;
    if (atContent) return focusContent();
    // The page chose it: its ring only for a person who came by a key.
    const link = list.linkOf(list.stopWith(spot));
    if (link) focusByPage(link);
  });
  // After an entry is chosen with the keyboard (or at a phone's width), the focus goes to its content;
  // back at the list, to the entry it came from.
  const then = useRef<'content' | SettingsSpot | null>(null);
  useEffect(() => {
    const next = then.current;
    then.current = null;
    if (next === 'content') focusContent();
    else list.linkOf(list.listed(next))?.focus();
  });
  return (next) => void (then.current = next);
}

interface ContentProps {
  /** What of the entry to show first. */
  focus: SettingsFocus;
  /** Goes on to another entry. */
  onOpen: (spot: SettingsSpot) => void;
  /** The title over the content, in place of the entry's own; null for that one. */
  onTitle: (title: string | null) => void;
  /** Closes the settings, over the First steps card. */
  onFirstSteps: () => void;
}

/** What stands in each entry: another area's, which the page puts here (page/settings.tsx). */
export type SettingsContents = Readonly<Record<ShownEntry, ComponentType<ContentProps>>>;

export interface SettingsWindowProps {
  /** The dialog that the window is in. */
  frame: Frame;
  contents: SettingsContents;
  board: BoardResponse;
  /** What the address names, or null for nothing in particular. */
  asked: SettingsSpot | null;
  focus: SettingsFocus;
  /** Changes the address to another entry, a part of one, or none (the list, at a phone's width). */
  onChoose: (spot: SettingsSpot | null) => void;
  /** Asks the assistant for what no setting was found for; null for a person without one. */
  onAsk: ((text: string) => void) | null;
  onClose: () => void;
  /** Shows the First steps card, from Your AI without a workspace. */
  onFirstSteps: () => void;
}

export function SettingsWindow({ frame, contents, board, asked, focus, onChoose, onAsk, onClose, onFirstSteps }: SettingsWindowProps) {
  const contentRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const phone = usePhone();
  const here = useHere(board);
  const list = useEntryList(here);
  const typed = useUnsavedForms();

  // Some of it depends on what the server offers, which comes a moment after the board: until then
  // what the address names waits for that, on an empty right side.
  const offered = asked !== null && isOffered(asked, here) && isOffered(entryOf(asked), here);
  const waiting = asked !== null && !offered && here.options === null;
  const current = offered && !isLeaving(entryOf(asked)) ? asked : null;
  const entry = current ? (entryOf(current) as ShownEntry) : phone || waiting ? null : (list.shown[0] ?? null);
  const spot = current ?? entry;
  const view = phone && current === null ? 'list' : 'entry';
  // An address that names what this session is not offered opens the window at the entry it would be in, or else at none; one
  // of what has a page of its own leads there.
  useEffect(() => {
    if (asked === null || current !== null || waiting) return;
    const at = entryOf(asked);
    onChoose(offered ? asked : asked !== at && !isLeaving(at) && isOffered(at, here) ? at : null);
  });

  // Before the focus goes to a part that did not show yet.
  useLayoutEffect(() => frame.show(view, view === 'entry' && entry ? titleId : frame.side));
  // Each entry begins at its top; a part that was asked for comes into view after this.
  useLayoutEffect(() => {
    // In braces: newer browsers answer with a promise here, which React would take for what to do at the end.
    contentRef.current?.scrollTo(0, 0);
  }, [entry]);
  const focusThen = useOpened({ content: contentRef, list, spot, waiting, atContent: view === 'entry' && (phone || (current !== null && current !== entry)) });

  const close = () => typed.leave(onClose);
  const open = (each: SettingsSpot, keyboard: boolean) => {
    if (isLeaving(entryOf(each))) return typed.leave(() => onChoose(each));
    const go = () => {
      list.moveTo(null);
      if (keyboard || phone) focusThen('content');
      if (each !== current) onChoose(each);
    };
    if (entryOf(each) === entry) go();
    else typed.leave(go);
  };
  const back = () =>
    typed.leave(() => {
      focusThen(current);
      onChoose(null);
    });

  const acts: FrameActs = {
    // Escape: a search with text in it is cleared first; at a phone's width an entry goes back to the list.
    onEscape: () => {
      if (typed.asked) typed.asked.keep();
      else if (document.activeElement === list.box.current && list.query) list.search('');
      else if (phone && current !== null) back();
      else close();
    },
    onBeside: close,
    onKeyDown: (event) => {
      if (event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey && !typing(event.target)) {
        event.preventDefault();
        list.box.current?.focus();
      }
    },
  };
  useLayoutEffect(() => {
    frame.acts.current = acts;
  });

  return (
    <div className="dialog-body settings-shell">
      <div className="settings-side">
        <header className="settings-side-head">
          <h2 id={frame.side}>{t('Settings')}</h2>
          <button type="button" className="icon-button settings-side-close" aria-label={t('Close')} onClick={close}>
            <CloseIcon size={14} />
          </button>
        </header>
        <EntryList list={list} here={here} chosen={spot} marked={view === 'entry'} onOpen={open} onAsk={onAsk && ((text) => typed.leave(() => onAsk(text)))} />
      </div>
      <SettingsShellContext value={typed.shell}>
        <PartsContext value={{ here, asked: current }}>
          <Entry Content={entry && contents[entry]} entry={entry} here={here} focus={focus} contentRef={contentRef} titleId={titleId} onBack={phone ? back : undefined} onClose={close} onOpen={(each) => open(each, false)} onFirstSteps={onFirstSteps}>
            {/* A form's own buttons (parts/settings-foot.tsx); empty, it takes no room. */}
            <footer className="dialog-foot" ref={typed.setFoot} hidden={typed.asked !== null} />
            {typed.asked && <UnsavedQuestion onKeep={typed.asked.keep} onDiscard={typed.asked.discard} />}
          </Entry>
        </PartsContext>
      </SettingsShellContext>
    </div>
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
  onOpen: (spot: SettingsSpot) => void;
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
        <WithHint about={title} hint={entry && !override && spotLead(entry, here)}>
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
