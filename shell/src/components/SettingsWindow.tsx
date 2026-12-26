// The settings window: every entry this session is offered, always listed on the left under its
// heading, with a search over them; the chosen entry on the right. Each entry has an address,
// `/settings/<entry>` (settings-entries.ts); the board opens the window at the entry its address
// names, choosing an entry changes the address in place, and the browser's back closes it. At a
// phone's width the window fills the screen: the list first, and an entry over it with a way back.
//
// What is switched or chosen is saved at once, so nothing here says "Done". Only something typed waits
// for its own button: whatever would leave it, asks first, at the window's foot (settings-foot.tsx).

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { BoardClient, ClientState } from '../client.ts';
import { focusByPage } from '../focus.ts';
import { loadPage, navigate } from '../hooks.ts';
import { LANGUAGE_NAMES, t, useLanguage } from '../i18n/index.ts';
import { kept, useKept } from '../server/index.ts';
import { entryName, isLeaving, offersAccountSettings, settingsPath, type SettingsEntry, type ShownEntry } from '../settings-place.ts';
import { SignOutPanel, StorageNote, TimezonePanel, useStorage, zoneLabel } from './AccountMenu.tsx';
import { AgentsPanel } from './Agents.tsx';
import { AppsSettings } from './Apps.tsx';
import { ChannelsSettings } from './Channels.tsx';
import { DatabaseSettings } from './Database.tsx';
import { AccountSettings } from './DeleteAccount.tsx';
import { ExportSettings } from './Export.tsx';
import { WithHint } from './Hint.tsx';
import { BoardHistory } from './History.tsx';
import { BackIcon, ChevronIcon, CloseIcon, LeaveIcon, SearchIcon } from './icons.tsx';
import { AccountsSettings } from './Accounts.tsx';
import { LanguageChoice } from './LanguageSwitch.tsx';
import { NewAccountsSettings } from './NewAccounts.tsx';
import { AddressPanel } from './Mail.tsx';
import { PageAccountsPanel } from './PageAccounts.tsx';
import { PasskeysSettings } from './Passkeys.tsx';
import { PlaybooksSettings } from './Playbooks.tsx';
import { SignInsSettings } from './SignIns.tsx';
import { PeopleSettings } from './People.tsx';
import { ProjectsSettings } from './Projects.tsx';
import { ProposalsSettings } from './Proposals.tsx';
import { SecretsSettings } from './Secrets.tsx';
import { MailboxSettings } from './Mailbox.tsx';
import { AgentSettings, LookEntry, PageSettingsPanel } from './Settings.tsx';
import {
  entryHeading,
  entryIcon,
  entryLead,
  HEADING_NAMES,
  HEADING_ORDER,
  matchingEntries,
  offeredEntries,
  settingsSections,
} from './settings-entries.ts';
import { searchWords } from '../fold.ts';
import { SourcesSettings } from './Sources.tsx';
import { WorkspaceSettings } from './WorkspaceSettings.tsx';
import { ConnectorSettings } from './Connectors.tsx';
import { SettingsShellContext } from './settings-foot.tsx';
import { useWindow } from '../windows.ts';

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

/** Whether a key press goes into something that takes text, where `/` is a character. */
function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return target instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'range', 'color', 'file'].includes(target.type);
}

/** A click that the browser should handle itself: a new tab or window, or a download. */
function modified(event: React.MouseEvent): boolean {
  return event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
}

/** A part of an entry to show first: the internet levels of Models and internet, or a project's card under Projects. */
export type SettingsFocus = 'internet' | 'leave-workspace' | { project: string } | null;

interface SettingsWindowProps {
  state: ClientState;
  client: BoardClient;
  /** The handle of the board shown, for "Your page". */
  user: string;
  /** The entry the address names, or null for none in particular. */
  asked: ShownEntry | null;
  /** A part of an entry to show first: the internet levels of Models and internet, a project's card under Projects. */
  focus: SettingsFocus;
  /** Changes the address to another entry, or to none (the list, at a phone's width). */
  onChoose: (entry: ShownEntry | null) => void;
  onClose: () => void;
  /** Shows the First steps card, from Your AI without a workspace. */
  onFirstSteps: () => void;
}

export function SettingsWindow({ state, client, user, asked, focus, onChoose, onClose, onFirstSteps }: SettingsWindowProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const ids = { side: useId(), title: useId(), nav: useId() };
  const phone = usePhone();
  const storage = useStorage(client);
  // "Advanced" opened by hand; a search and an entry in it open it too.
  const [advanced, setAdvanced] = useState(false);
  const [query, setQuery] = useState('');
  // The title of Routines while a routine is made or changed.
  const [override, setOverride] = useState<string | null>(null);
  // The entry the list's one tab stop is on, once the arrow keys moved it.
  const [roving, setRoving] = useState<SettingsEntry | null>(null);
  // After an entry is chosen with the keyboard (or at a phone's width), the focus goes to its content;
  // back at the list, to the entry it came from.
  const focusNext = useRef<'content' | SettingsEntry | null>(null);

  // Whether "Your name in tiles" has anything to show.
  useEffect(() => {
    if (state.board?.mode !== 'server') return;
    void client.loadPeopleAnswers();
    void client.loadAskStops();
  }, [client, state.board?.mode]);

  // The forms with something typed that is not saved, and what was pressed that would leave them.
  const unsaved = useRef(new Set<string>());
  const [question, setQuestion] = useState<{ go: () => void; from: Element | null } | null>(null);
  const [foot, setFoot] = useState<HTMLElement | null>(null);
  const mark = useCallback((id: string, on: boolean) => {
    if (on) unsaved.current.add(id);
    else unsaved.current.delete(id);
    if (unsaved.current.size === 0) setQuestion(null);
  }, []);
  const shell = useMemo(() => ({ foot, mark }), [foot, mark]);
  /** Does it at once, or asks first where something typed would be lost. */
  const leaveTyped = (go: () => void) => {
    if (unsaved.current.size === 0) go();
    else setQuestion({ go, from: document.activeElement });
  };
  const close = () => leaveTyped(onClose);
  const keepEditing = () => {
    if (question?.from instanceof HTMLElement && question.from.isConnected) question.from.focus();
    setQuestion(null);
  };

  const words = searchWords(query);
  const offered = offeredEntries(state, asked, words.length > 0);
  const shown = offered.filter((entry): entry is ShownEntry => !isLeaving(entry));
  // Some entries depend on what the server offers, which comes a moment after the board: until then
  // an entry the address names waits for them, on an empty right side.
  const waiting = asked !== null && !shown.includes(asked) && state.mailOptions === null;
  const current: ShownEntry | null = asked !== null && shown.includes(asked) ? asked : null;
  const entry: ShownEntry | null = current ?? (phone || waiting ? null : (shown[0] ?? null));
  const view = phone && current === null ? 'list' : 'entry';

  // An address that names an entry this session is not offered opens the window at none.
  useEffect(() => {
    if (asked !== null && !shown.includes(asked) && state.mailOptions !== null) onChoose(null);
  });

  // The lead of Routines names their time zone.
  useKept(kept('GET /api/routines'));
  const title = entry === null ? '' : entry === 'routines' && override ? override : entryName(entry, state);
  const found = matchingEntries(offered, words, state);
  const unfolded = advanced || words.length > 0 || (entry !== null && entryHeading(entry) === 'advanced');
  const tabStop = roving !== null && found.includes(roving) ? roving : entry !== null && found.includes(entry) ? entry : (found[0] ?? null);

  const entryOf = (each: SettingsEntry | null) => (each ? navRef.current?.querySelector<HTMLElement>(`[data-entry="${each}"]`) : null);
  const focusEntry = (each: SettingsEntry | null) => entryOf(each)?.focus();

  // The focus on opening: the list's entry, or the content where the list is not shown; for an entry
  // the address names, once the list has it.
  const focused = useRef(false);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    if (focused.current || waiting) return;
    focused.current = true;
    if (view === 'entry' && phone) contentRef.current?.focus();
    else {
      // The page chose it: its ring only for a person who came by a key.
      const shown = entryOf(tabStop);
      if (shown) focusByPage(shown);
    }
  });
  useWindow(ref);
  useEffect(() => {
    const next = focusNext.current;
    if (next === null) return;
    focusNext.current = null;
    if (next === 'content') contentRef.current?.focus();
    else focusEntry(next);
  });

  const choose = (each: ShownEntry, keyboard: boolean) => {
    const go = () => {
      setRoving(null);
      if (keyboard || phone) focusNext.current = 'content';
      if (each !== current) onChoose(each);
    };
    if (each === entry) go();
    else leaveTyped(go);
  };
  /** Back to the list at a phone's width, the focus on the entry it came from. */
  const back = () =>
    leaveTyped(() => {
      focusNext.current = current;
      onChoose(null);
    });
  const leave = (each: 'your-page' | 'lists') => {
    if (each === 'lists') {
      navigate('/lists', { replace: true });
      return;
    }
    // A page has a policy of its own: it opens with a full load, and the browser's back leads to the board.
    window.history.replaceState(null, '', '/');
    loadPage(`/${user}`);
  };
  const open = (each: SettingsEntry, keyboard: boolean) => {
    if (isLeaving(each)) leaveTyped(() => leave(each));
    else choose(each, keyboard);
  };

  const onNavKey = (event: React.KeyboardEvent<HTMLElement>) => {
    const links = [...(navRef.current?.querySelectorAll<HTMLElement>('.settings-entries:not([hidden]) [data-entry]') ?? [])];
    const at = document.activeElement instanceof HTMLElement ? links.indexOf(document.activeElement) : -1;
    const to = event.key === 'ArrowDown' ? Math.min(at + 1, links.length - 1) : event.key === 'ArrowUp' ? Math.max(at - 1, 0) : event.key === 'Home' ? 0 : event.key === 'End' ? links.length - 1 : null;
    if (to === null || links.length === 0) return;
    event.preventDefault();
    links[to]?.focus();
  };

  return (
    <dialog
      ref={ref}
      className="dialog settings-dialog"
      aria-labelledby={view === 'entry' && entry ? ids.title : ids.side}
      data-view={view}
      onClose={onClose}
      onCancel={(event) => {
        // Escape: a search with text in it is cleared first; at a phone's width an entry goes back to the list.
        event.preventDefault();
        if (question) keepEditing();
        else if (document.activeElement === searchRef.current && query) setQuery('');
        else if (phone && current !== null) back();
        else close();
      }}
      onClick={(event) => {
        if (event.target === ref.current) close();
      }}
      onKeyDown={(event) => {
        if (event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey && !typing(event.target)) {
          event.preventDefault();
          searchRef.current?.focus();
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
          <label className="settings-search">
            <SearchIcon size={14} />
            <input
              ref={searchRef}
              className="input"
              type="text"
              role="searchbox"
              aria-label={t('Search the settings')}
              aria-controls={ids.nav}
              placeholder={t('Search')}
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setRoving(null);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  if (found[0]) open(found[0], true);
                } else if (event.key === 'ArrowDown') {
                  event.preventDefault();
                  focusEntry(tabStop);
                }
              }}
            />
          </label>
          <nav className="settings-nav" id={ids.nav} aria-label={t('Settings')} ref={navRef} onKeyDown={onNavKey}>
            {HEADING_ORDER.map((heading) => {
              const under = found.filter((each) => entryHeading(each) === heading);
              if (under.length === 0) return null;
              const headingId = `${ids.nav}-${heading}`;
              return (
                <section key={heading} className="settings-group" aria-labelledby={headingId}>
                  <h3 className="settings-group-name" id={headingId}>
                    {heading === 'advanced' ? (
                      <button type="button" className="settings-unfold" aria-expanded={unfolded} onClick={() => setAdvanced(!unfolded)}>
                        {HEADING_NAMES[heading]()}
                        <ChevronIcon size={12} />
                      </button>
                    ) : (
                      HEADING_NAMES[heading]()
                    )}
                  </h3>
                  <ul className="settings-entries" role="list" hidden={heading === 'advanced' && !unfolded}>
                    {under.map((each) => (
                      <li key={each}>
                        <EntryLink
                          entry={each}
                          state={state}
                          user={user}
                          current={each === entry && view === 'entry'}
                          tabStop={each === tabStop}
                          onFocus={() => setRoving(each)}
                          onOpen={(keyboard) => open(each, keyboard)}
                        />
                      </li>
                    ))}
                  </ul>
                  {heading === 'data' && storage && words.length === 0 && <StorageNote storage={storage} />}
                </section>
              );
            })}
          </nav>
          {found.length === 0 && (
            <p className="settings-none" role="status">
              {t('No setting matches “{text}”.', { text: query.trim() })}
            </p>
          )}
        </div>
        <div className="settings-main">
          <header className="dialog-head">
            {phone && (
              <button type="button" className="icon-button settings-back" aria-label={t('Back to the settings')} onClick={back}>
                <BackIcon size={14} />
              </button>
            )}
            <WithHint about={title} hint={entry && !override && entryLead(entry, state)}>
              <h2 id={ids.title}>{title}</h2>
            </WithHint>
            <button type="button" className="icon-button" aria-label={t('Close')} onClick={close}>
              <CloseIcon size={14} />
            </button>
          </header>
          <div className="settings-content" ref={contentRef} tabIndex={-1}>
            {entry && (
              <SettingsShellContext value={shell}>
                <EntryContent
                  key={entry}
                  entry={entry}
                  state={state}
                  client={client}
                  focus={focus}
                  onModels={() => choose('agent', false)}
                  onOpen={(entry) => choose(entry, false)}
                  onFirstSteps={onFirstSteps}
                  onTitle={setOverride}
                />
              </SettingsShellContext>
            )}
          </div>
          {/* A form's own buttons (settings-foot.tsx); empty, it takes no room. */}
          <footer className="dialog-foot" ref={setFoot} hidden={question !== null} />
          {question && <Unsaved onKeep={keepEditing} onDiscard={question.go} />}
        </div>
      </div>
    </dialog>
  );
}

/** Asks before something typed is left, in the place of the form's own buttons. */
function Unsaved({ onKeep, onDiscard }: { onKeep: () => void; onDiscard: () => void }) {
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => keep.current?.focus(), []);
  return (
    <footer className="dialog-foot" data-testid="settings-unsaved">
      <p role="alert">{t('Discard your changes?')}</p>
      <button type="button" className="button button-danger" onClick={onDiscard}>
        {t('Discard')}
      </button>
      <button type="button" className="button" ref={keep} onClick={onKeep}>
        {t('Keep editing')}
      </button>
    </footer>
  );
}

interface EntryLinkProps {
  entry: SettingsEntry;
  state: ClientState;
  user: string;
  current: boolean;
  tabStop: boolean;
  onFocus: () => void;
  onOpen: (keyboard: boolean) => void;
}

/** An entry of the list: its icon and name, a value for three of them, an arrow for one that leads out. */
function EntryLink({ entry, state, user, current, tabStop, onFocus, onOpen }: EntryLinkProps) {
  const Icon = entryIcon(entry);
  const leaving = isLeaving(entry);
  const language = useLanguage();
  const href = entry === 'your-page' ? `/${user}` : entry === 'lists' ? '/lists' : settingsPath(entry);
  const value = entry === 'address' ? (state.address ?? t('Not set')) : entry === 'timezone' ? (state.timezone ? zoneLabel(state.timezone) : t('Not set')) : entry === 'language' ? LANGUAGE_NAMES[language] : null;
  return (
    <a
      className="settings-entry"
      href={href}
      data-entry={entry}
      aria-current={current ? 'page' : undefined}
      tabIndex={tabStop ? 0 : -1}
      title={entry === 'timezone' ? t('The time zone your routines run in') : undefined}
      onFocus={onFocus}
      onClick={(event) => {
        if (modified(event)) return;
        event.preventDefault();
        // A click from the keyboard (Enter) has no pointer behind it.
        onOpen(event.detail === 0);
      }}
    >
      <Icon size={15} />
      <span className="settings-entry-name">{entryName(entry, state)}</span>
      {value !== null && <span className="settings-entry-value">{value}</span>}
      {leaving && (
        <span className="settings-entry-leaves" title={t('Leaves the settings')}>
          <LeaveIcon size={13} />
          <span className="sr-only">{t('Leaves the settings')}</span>
        </span>
      )}
    </a>
  );
}

interface EntryContentProps {
  entry: ShownEntry;
  state: ClientState;
  client: BoardClient;
  focus: SettingsFocus;
  onModels: () => void;
  /** Goes on to another entry. */
  onOpen: (entry: ShownEntry) => void;
  onFirstSteps: () => void;
  onTitle: (title: string | null) => void;
}

/** The whole content of an entry, on the right. */
function EntryContent({ entry, state, client, focus, onModels, onOpen, onFirstSteps, onTitle }: EntryContentProps) {
  const section = settingsSections.all().find((one) => one.entry === entry);
  if (section) return <section.Content onOpen={onOpen} onTitle={onTitle} />;
  switch (entry) {
    case 'look':
      return <LookEntry state={state} client={client} />;
    case 'history':
      return (
        <div className="settings-body">
          <BoardHistory state={state} client={client} />
        </div>
      );
    case 'agents':
      return <AgentsPanel state={state} client={client} onModels={onModels} onFirstSteps={onFirstSteps} />;
    case 'agent':
      return <AgentSettings state={state} client={client} focus={focus === 'internet' ? 'internet' : null} />;
    case 'channels':
      return <ChannelsSettings state={state} client={client} />;
    case 'playbooks':
      return <PlaybooksSettings state={state} client={client} />;
    case 'secrets':
      return <SecretsSettings state={state} client={client} />;
    case 'mailbox':
      return <MailboxSettings state={state} client={client} />;
    case 'database':
      return <DatabaseSettings state={state} client={client} />;
    case 'projects':
      return <ProjectsSettings state={state} client={client} project={focus !== null && typeof focus === 'object' ? focus.project : null} />;
    case 'sources':
      return <SourcesSettings state={state} client={client} />;
    case 'workspace':
      return <WorkspaceSettings state={state} client={client} leaving={focus === 'leave-workspace'} />;
    case 'connectors':
      return <ConnectorSettings state={state} client={client} />;
    case 'page':
      return <PageSettingsPanel state={state} client={client} />;
    case 'page-accounts':
      return <PageAccountsPanel state={state} client={client} />;
    case 'people':
      return <PeopleSettings state={state} client={client} />;
    case 'new-accounts':
      return <NewAccountsSettings state={state} client={client} />;
    case 'accounts':
      return <AccountsSettings state={state} client={client} />;
    case 'proposals':
      return <ProposalsSettings state={state} client={client} />;
    case 'language':
      return (
        <div className="settings-body">
          <LanguageChoice client={client} />
        </div>
      );
    case 'address':
      return <AddressPanel address={state.address} appName={state.board?.appName ?? ''} client={client} />;
    case 'timezone':
      return <TimezonePanel timezone={state.timezone} client={client} />;
    case 'passkeys':
      return <PasskeysSettings state={state} client={client} />;
    case 'sign-ins':
      return <SignInsSettings state={state} client={client} />;
    case 'apps':
      return <AppsSettings state={state} client={client} />;
    case 'account':
      return (
        <div className="settings-body account-tab">
          <ExportSettings state={state} client={client} />
          {offersAccountSettings(state) && <AccountSettings state={state} client={client} />}
        </div>
      );
    case 'sign-out':
      return <SignOutPanel client={client} />;
    // Another area's, which the page puts here (settingsSections).
    case 'arrange':
    case 'routines':
    case 'fits':
      return null;
  }
}
