// Taking an entry of the library or a starter of the gallery,
// from a card of the gallery or an offer card in the chat, always after a click.
// Every take names the version the person saw. Another person's entry, with a script or without, is
// taken only from the step, which says in one sentence who wrote its page and that a widget's page
// can pass on what is put into it, and offers to read that page (a widget's page can send
// what it holds anywhere). For an entry with a script the same
// step shows the script's files in full, what can be read of what it contacts, what else a script
// can reach, and which of the taker's secrets it gets from its first run; only that step sends
// `"script": "seen"`, with the version it showed and the hash of the files it showed. An entry that goes with a project of packages
// is taken only from the step too, also one's own: before the script, the main package and its
// version, how many others come with it (all of them in a part that opens), the hosts it will reach,
// what the person who offered it says it is for, and what its code can do; the step sends the
// project's digest as it showed it (lock, hosts, package, purpose, its gallery's version), and then shows that the packages are being installed until the tile
// is there. An idea of the gallery shared with everyone that brings instructions for the assistant shows
// their whole text in the step, with an unticked box: the take sends the SHA-256 of the text shown
// when it is ticked, else "no", and the tile comes with them switched off. When the entry changed meanwhile (409 `changed`),
// the page shows it again, the step too, and never takes it by itself. An account has one take at a
// time: while one waits, every button that takes waits.

import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { EntryProjectView, LibraryEntry, LibraryEntryFull, LibraryFile, TriggerOutcome } from '@tilee/hub/shared';
import { errorSentence, HubError, isWaking, notWoken, type BoardClient } from '../client.ts';
import { needsScriptStep, needsTakeStep, pageFile, playbookSentence, scriptFiles, secretsItGets, visibleSegments } from '../gallery.ts';
import { language, t } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import { AlertIcon, CloseIcon, KeyIcon } from './icons.tsx';
import { FromPyPI, Hosts, MainPackage, PackagesList, Reach } from './ProjectParts.tsx';
import { joinAnd } from './Tile.tsx';
import { onBoardLine } from './TileUpdate.tsx';
import { settingsPlace } from '../settings-place.ts';

/** What a take is for: put it on the board as it is, or start from it with the builder. */
export type TakeAction = 'add' | 'start';

type TakeState =
  | { phase: 'idle' }
  | { phase: 'loading'; action: TakeAction }
  /** The step of another person's entry, open. */
  | { phase: 'script'; action: TakeAction; entry: LibraryEntryFull; gets: string[] | null; changed: boolean }
  /** The take waits; `installing` while the packages of its project are being installed first. */
  | { phase: 'taking'; action: TakeAction; installing?: boolean }
  | { phase: 'done'; action: TakeAction; widget: string }
  | { phase: 'failed'; action: TakeAction; error: string };

/** Why a take did not start or did not happen, in the page's words. */
export function takeErrorText(error: unknown): string {
  if (notWoken(error)) return errorSentence(error);
  if (error instanceof HubError) {
    if (error.status === 429) return t('You took many tiles in the last hour, the most there may be. Try again later.');
    switch (error.code) {
      case 'workspace_offline':
        return t('Your workspace is offline. Start it, then try again.');
      case 'unknown_entry':
        return t('This is no longer in the gallery.');
      case 'take_pending':
        return t('Another tile is being added to your board right now. Try again once it is there.');
      case 'changed':
        return t('This changed since you looked at it. Look at it again, then take it.');
      case 'project_in_the_way':
        return t('A project of the same name is in your workspace already, or a request for one waits. Remove or change it in {place}, then take the tile again.', { place: settingsPlace('projects') });
      case 'too_many_projects':
        return t('Your workspace has no free place for this tile’s project. Remove a project in {place}, then take the tile again.', { place: settingsPlace('projects') });
      case 'not_protected':
        return t('This tile runs a project, which needs a workspace with separate users. Your administrator updates it first.');
      default:
        return errorSentence(error);
    }
  }
  return errorSentence(error);
}

/** How a take ended, when it did not: the runner's sentence, or the page's. */
export function outcomeText(outcome: TriggerOutcome): string {
  return outcome.message ? saidText(outcome.message, outcome.messageSaid) : t('The workspace did not answer. Try again in a moment.');
}

/**
 * Whose tile it is, said wherever another person's widget comes onto the person's board: a take of their
 * entry, an update of it, and putting their shared widget on one's board. "Comes from", not "made by":
 * they may have taken it from somebody else. "May see": a tile's page can pass on what is typed into it,
 * and what an editor writes into a shared tile is its owner's data.
 */
export function othersPageSentence(name: string): string {
  return t('This tile comes from {name}, who may see what you type into it. Only add it if you trust them.', { name });
}

/**
 * The same for an idea of a gallery: its page was written by someone outside
 * this server, by the name they gave or by none.
 */
export function outsidePageSentence(credit: string): string {
  return credit
    ? t('This tile comes from {name}, outside this server, who may see what you type into it. Only add it if you trust them.', { name: credit })
    : t('This tile comes from someone outside this server, who may see what you type into it. Only add it if you trust them.');
}

/**
 * Whether the entry's widget.json says that it is made to know
 * the people it is shared with. Only the word: the switch is the taker's, when sharing it.
 */
function madeForPeople(files: readonly LibraryFile[]): boolean {
  try {
    const manifest = JSON.parse(files.find((f) => f.path === 'widget.json')?.content ?? '') as { people?: unknown };
    return manifest !== null && typeof manifest === 'object' && manifest.people === true;
  } catch {
    return false;
  }
}

/** The entry a 409 `changed` brings, when it is one. */
function changedEntry(error: HubError, id: string): LibraryEntryFull | null {
  const entry = error.details.entry as Partial<LibraryEntryFull> | undefined;
  return entry && entry.id === id && typeof entry.version === 'number' && Array.isArray(entry.files) ? (entry as LibraryEntryFull) : null;
}

interface Options {
  client: BoardClient;
  entry: LibraryEntry;
  /** Where the buttons are: the gallery's cards, or the offer cards under a builder's answer. */
  where: 'gallery' | 'chat';
  /** The entry with its files, when the caller has it already in the version shown (it loads it otherwise). */
  full?: LibraryEntryFull | null;
  /** After a take that worked: what to do next, with the name the copy got. */
  onTaken: (action: TakeAction, widget: string) => void;
  /** The entry is gone (404), or it changed (409): the caller loads it again. */
  onGone?: () => void;
}

/**
 * A take with its script step. `start(action)` takes it, after the step when the entry needs one;
 * `dialog` is the step's dialog while it is open; `waiting` is true while any take of this page waits;
 * `wakes` while this take waits for the workspace's wake, which its button says.
 */
export function useTake({ client, entry, where, full, onTaken, onGone }: Options): { state: TakeState; start: (action: TakeAction) => void; dialog: React.ReactNode; waiting: boolean; wakes: boolean; installing: boolean } {
  const [state, setState] = useState<TakeState>({ phase: 'idle' });
  const waiting = useSyncExternalStore(client.subscribe, () => client.getState().taking !== null);
  const waking = useSyncExternalStore(client.subscribe, () => isWaking(client.getState().board?.workspace));
  const live = useRef(true);
  /** The button that opened the script step, which gets the focus back when the step closes. */
  const opener = useRef<HTMLElement | null>(null);
  const inStep = state.phase === 'script';
  useEffect(() => {
    if (inStep || !opener.current) return;
    const button = opener.current;
    opener.current = null;
    if (button.isConnected && (document.activeElement === document.body || document.activeElement === null)) button.focus();
  }, [inStep]);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const set = (next: TakeState) => {
    if (live.current) setState(next);
  };

  /** The step, for this version of the entry. */
  const step = async (action: TakeAction, files: LibraryEntryFull, changed: boolean) => {
    // Which of the secrets it declares are set already; when that cannot be known, the step says so.
    // Not known (no answer, or the list is not available): the step names every one it declares.
    const gets = files.wantsSecrets.length === 0 ? [] : await client.secretNames().then((set) => (set === null ? null : secretsItGets(files.wantsSecrets, set)), () => null);
    set({ phase: 'script', action, entry: files, gets, changed });
  };

  /**
   * Takes `version`; with `seen`, from the script step that showed that version; with `lock`, the digest of the project the step showed;
   * with `playbook`, the person's word on the instructions for the assistant the step showed; with `hash`, the files shown.
   */
  const take = async (action: TakeAction, version: number, seen: boolean, lock: string | null = null, playbook: string | null = null, hash: string | null = null) => {
    set({ phase: 'taking', action });
    try {
      // A starter in the page's language, so that what is taken is what was shown.
      const body = { version, place: true as const, ...(seen ? { script: 'seen' as const } : {}), ...(lock ? { project: lock } : {}), ...(playbook ? { playbook } : {}), ...(hash ? { hash } : {}) };
      const outcome = await client.takeEntry(entry.id, body, language(), (project) => {
        if (project === 'installing') set({ phase: 'taking', action, installing: true });
      });
      if (outcome.ok && outcome.widget) {
        set({ phase: 'done', action, widget: outcome.widget });
        onTaken(action, outcome.widget);
      } else {
        set({ phase: 'failed', action, error: outcomeText(outcome) });
      }
    } catch (error) {
      if (error instanceof HubError && error.code === 'unknown_entry') onGone?.();
      if (error instanceof HubError && error.code === 'changed') {
        // Nothing was taken. The entry as it is now is shown again, never taken by itself.
        onGone?.();
        const current = changedEntry(error, entry.id) ?? (await client.libraryEntry(entry.id, language()).catch(() => null));
        if (current && needsTakeStep(current)) {
          await step(action, current, true);
          return;
        }
      }
      set({ phase: 'failed', action, error: takeErrorText(error) });
    }
  };

  const start = (action: TakeAction) => {
    if (state.phase === 'loading' || state.phase === 'taking' || waiting) return;
    if (!needsTakeStep(entry)) {
      void take(action, full?.version ?? entry.version, false);
      return;
    }
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    void (async () => {
      set({ phase: 'loading', action });
      try {
        const files = full && full.version === entry.version ? full : await client.libraryEntry(entry.id, language());
        await step(action, files, false);
      } catch (error) {
        if (error instanceof HubError && error.code === 'unknown_entry') onGone?.();
        set({ phase: 'failed', action, error: takeErrorText(error) });
      }
    })();
  };

  const dialog =
    state.phase === 'script' ? (
      <TakeDialog
        // A new version is a new step: nothing of the one before carries over.
        key={state.entry.version}
        entry={state.entry}
        gets={state.gets}
        changed={state.changed}
        waiting={waiting}
        label={takeLabel(state.action, where)}
        onCancel={() => set({ phase: 'idle' })}
        // The version this step showed, and "seen" from here alone, for an entry whose script it showed;
        // the lock of the project it showed; the word on the instructions it showed; the hash of the files it showed.
        onTake={(playbook) => void take(state.action, state.entry.version, needsScriptStep(state.entry), state.entry.project?.digest ?? null, playbook, state.entry.hash)}
      />
    ) : null;
  return { state, start, dialog, waiting, wakes: state.phase === 'taking' && waking, installing: state.phase === 'taking' && state.installing === true };
}

/** The name of a take's button, for each action. */
export function takeLabel(action: TakeAction, where: 'gallery' | 'chat'): string {
  if (action === 'start') return t('Start from this');
  return where === 'gallery' ? t('Add to my board') : t('Take it as it is');
}

/**
 * Text of a file as it is, with every character that would hide or turn text around shown as its
 * code point in a mark of its own (invisible and direction-changing characters
 * made visible in the views of files).
 */
export function ShownText({ text }: { text: string }) {
  return (
    <>
      {visibleSegments(text).map((segment, index) =>
        typeof segment === 'string' ? (
          segment
        ) : (
          <span key={index} className="code-invisible" title={t('An invisible character, or one that changes the direction of text')}>
            {segment.code}
          </span>
        ),
      )}
    </>
  );
}

interface StepProps {
  entry: LibraryEntryFull;
  /** The declared secrets the taker has set; null when the page could not learn which. */
  gets: string[] | null;
  /** The entry changed since the person last looked at it: this is it as it is now. */
  changed: boolean;
  /** A take of this page waits already. */
  waiting: boolean;
  /** The take's button, as on the card. */
  label: string;
  onCancel: () => void;
  /** With the SHA-256 of the instructions shown when the box is ticked, "no" when it is not, null for an entry without them. */
  onTake: (playbook: string | null) => void;
}

/**
 * Another person's entry, before it is taken. One step: who wrote its page and what
 * a widget's page can do with what is put into it, the page to read; for an entry with a script, the
 * script too, what it contacts and reaches, and the secrets it gets.
 */
function TakeDialog({ entry, gets, changed, waiting, label, onCancel, onTake }: StepProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  const withScript = needsScriptStep(entry);
  const scripts = withScript ? scriptFiles(entry.files) : [];
  const hosts = joinAnd(entry.contacts);
  const [follow, setFollow] = useState(false);
  const instructions = entry.instructions ?? null;
  return (
    <dialog
      ref={ref}
      className={withScript ? 'dialog take-dialog script-dialog' : 'dialog take-dialog'}
      aria-labelledby={titleId}
      data-version={entry.version}
      onClose={onCancel}
      onClick={(event) => {
        if (event.target === ref.current) ref.current?.close();
      }}
    >
      <div className="dialog-body">
        <header className="dialog-head">
          <div>
            <h2 id={titleId}>{t('Before you take “{title}”', { title: entry.title })}</h2>
            <p className="dialog-lead" data-testid="take-sentence">
              {entry.gallery ? outsidePageSentence(entry.by.name) : othersPageSentence(entry.by.name)}
            </p>
            {entry.onBoard && entry.onBoard.length > 0 && (
              // Taking it again makes a second tile beside the one there; an update is in that tile's menu.
              <p className="dialog-lead" data-testid="take-on-board">
                {entry.onBoard.map((tile) => onBoardLine(tile, (entry.onBoard?.length ?? 0) > 1)).join(' · ')}
              </p>
            )}
            {entry.playbook && !instructions && (
              // This take writes no instructions for the assistant: the page gets their text only when it would.
              <p className="dialog-lead" data-testid="take-playbook">
                {playbookSentence(entry, true)}
              </p>
            )}
            {madeForPeople(entry.files) && (
              <p className="dialog-lead" data-testid="take-people">
                {t('It is made to know the people you share it with. It learns nothing of them unless you switch that on when you share it, and each of them agrees.')}
              </p>
            )}
            {withScript && (
              <p className="dialog-lead" data-testid="script-sentence">
                {entry.gallery && !entry.by.name
                  ? entry.contacts.length > 0
                    ? t('This tile brings a script by someone outside this server. It runs in your workspace and contacts {hosts}.', { hosts })
                    : t('This tile brings a script by someone outside this server. It runs in your workspace; no address it contacts can be read from it.')
                  : entry.contacts.length > 0
                    ? t('This tile brings a script by {name}. It runs in your workspace and contacts {hosts}.', { name: entry.by.name, hosts })
                    : t('This tile brings a script by {name}. It runs in your workspace; no address it contacts can be read from it.', { name: entry.by.name })}
              </p>
            )}
          </div>
          <button type="button" className="icon-button" aria-label={t('Close')} onClick={() => ref.current?.close()}>
            <CloseIcon size={14} />
          </button>
        </header>
        {changed && (
          <p className="panel-notice" data-tone="danger" role="alert" data-testid="script-changed">
            <AlertIcon size={14} />
            <span>{t('Its owner changed it since you looked at it, and nothing was taken. This is it as it is now: read it again.')}</span>
          </p>
        )}
        {entry.project && <ProjectPart project={entry.project} by={entry.by.name} gallery={entry.gallery ? (entry.gallery.host ?? '') : null} />}
        {withScript && (
          <>
            <ul className="script-notes" data-testid="script-notes">
              <li>
                {entry.contacts.length > 0
                  ? t('These addresses are what could be read in the script’s text: while it runs, it can put together others and contact them too.')
                  : t('While it runs, it can put addresses together and contact them.')}
              </li>
              <li>{t('Like every script of your tiles, it can also read and change your workspace’s database and its file space, and read your repository.')}</li>
              {gets !== null && gets.length > 0 && (
                <li data-testid="script-secrets">
                  <KeyIcon size={12} /> {t('It will get your {names} from its first run.', { names: joinAnd(gets) })}
                </li>
              )}
              {gets === null && entry.wantsSecrets.length > 0 && (
                <li data-testid="script-secrets">
                  <KeyIcon size={12} /> {t('It will get your {names} if you have set them.', { names: joinAnd(entry.wantsSecrets) })}
                </li>
              )}
            </ul>
            <section className="share-section" aria-labelledby="script-files">
              <h3 id="script-files" className="share-heading">
                {t('Its script#files')}
              </h3>
              <p className="share-hint">{t('Read it before you take it: this is the code that will run.')}</p>
              {scripts.map((file) => (
                <div key={file.path} className="code-file">
                  <p className="code-file-name">
                    <code>{file.path}</code>
                  </p>
                  <pre className="code-file-text" tabIndex={0} aria-label={file.path}>
                    <ShownText text={file.content} />
                  </pre>
                </div>
              ))}
            </section>
          </>
        )}
        {instructions && <TakeInstructions text={instructions.text} version={entry.version} follow={follow} onFollow={setFollow} />}
        <PageCode file={pageFile(entry.files)} />
        <footer className="dialog-foot">
          <button type="button" className="button" onClick={() => ref.current?.close()}>
            {t('Cancel')}
          </button>
          <button type="button" className="button button-primary" disabled={waiting} onClick={() => onTake(instructions ? (follow ? instructions.sha256 : 'no') : null)}>
            {label}
          </button>
        </footer>
      </div>
    </dialog>
  );
}

/** The sentence on what instructions for the assistant reach, at a take and at an update. */
export function playbookReachSentence(): string {
  return t('Your assistant follows them for this tile, within its own rules, with what it reaches: your connected services, the web as far as you allow it, messages to your phone, every tile’s data and its notes. They cannot widen any of that.');
}

/** The box that lets the assistant follow instructions, unticked until the person ticks it. */
export function FollowBox({ follow, onFollow }: { follow: boolean; onFollow: (follow: boolean) => void }) {
  return (
    <label className="offer-consent-choice" data-testid="playbook-follow">
      <input type="checkbox" checked={follow} onChange={(event) => onFollow(event.target.checked)} />
      <span>{t('Let my assistant follow these instructions.')}</span>
    </label>
  );
}

/**
 * An idea's instructions for the assistant at a take: where they come from, what they reach, their
 * whole text as plain text, and the box. Without the tick the tile comes with them switched off.
 */
function TakeInstructions({ text, version, follow, onFollow }: { text: string; version: number; follow: boolean; onFollow: (follow: boolean) => void }) {
  return (
    <section className="share-section take-instructions" aria-labelledby="take-instructions" data-testid="take-instructions">
      <h3 id="take-instructions" className="share-heading">
        {t('Instructions for your assistant')}
      </h3>
      <p className="share-hint">{t('From the gallery shared with everyone, reviewed there, version {version}.', { version })}</p>
      <p className="share-hint">{playbookReachSentence()}</p>
      <pre className="code-file-text playbook-text" tabIndex={0} aria-label={t('Instructions for your assistant')} data-testid="take-instructions-text">
        <ShownText text={text} />
      </pre>
      <FollowBox follow={follow} onFollow={onFollow} />
      {!follow && <p className="field-hint">{t('Without the tick the tile comes with them switched off; you can switch them on later in its menu.')}</p>}
    </section>
  );
}

/**
 * The project of packages an entry goes with, as the hub copied it from the record of the person who
 * offered it, or, for a gallery's idea, the gallery's project it names: what will be installed, what
 * it will reach, what they (or the gallery) say it is for, and what its code can do. Shown before the
 * script, with the same parts as a request in Settings, Projects. `gallery` is the gallery's host
 * ('' for the product's own gallery), null for an entry of this server.
 */
export function ProjectPart({ project, by, gallery }: { project: EntryProjectView; by: string; gallery: string | null }) {
  return (
    <section className="share-section take-project" aria-labelledby="take-project" data-testid="take-project">
      <h3 id="take-project" className="share-heading">
        {t('Its project: {name}', { name: project.name })}
      </h3>
      <p className="share-hint">{t('Taking it sets this project up in your workspace first, and the tile follows. It shows in {place}, where you can remove it.', { place: settingsPlace('projects') })}</p>
      {gallery !== null && (
        <p className="share-hint" data-testid="take-project-gallery">
          {gallery
            ? t('The project comes from the gallery at {host}, as its maintainers merged it; nobody on this server checked its packages.', { host: gallery })
            : t('The project comes from the gallery shared with everyone, as its maintainers merged it; nobody on this server checked its packages.')}
        </p>
      )}
      <MainPackage p={project} />
      <FromPyPI count={project.packages.length} />
      <PackagesList packages={project.packages} />
      <Hosts hosts={project.hosts} />
      {project.purpose && (
        <p className="field-hint" data-testid="take-project-purpose">
          {gallery !== null ? t('What the gallery says it is for: {purpose}', { purpose: project.purpose }) : t('What {name} says it is for: {purpose}', { name: by, purpose: project.purpose })}
        </p>
      )}
      <Reach />
    </section>
  );
}

/** The entry's page, to read if the person wants to, as the script is shown, hidden characters made visible. */
function PageCode({ file }: { file: LibraryFile | undefined }) {
  const [open, setOpen] = useState(false);
  if (!file) return null;
  return (
    <details className="code-file take-page-code" open={open} onToggle={(event) => setOpen(event.currentTarget.open)} data-testid="page-code">
      <summary className="code-file-name">
        {t('Read the page’s code')} <code>{file.path}</code>
      </summary>
      {open && (
        <pre className="code-file-text" tabIndex={0} aria-label={file.path}>
          <ShownText text={file.content} />
        </pre>
      )}
    </details>
  );
}
