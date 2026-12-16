// Updating a taken tile to the newest version of what it was taken from, from the tile's menu or
// the gallery's card, never by itself. The dialog says in words what changes before the yes: from
// which version to which, the source's title and description now, the page, each script that comes,
// changes or goes (with the step a take shows for another person's script: who wrote it, what it
// contacts and reaches, which secrets it gets, its files to read), secrets it newly asks for or stops
// asking for, hosts newly contacted, a project of packages it sets up or changes (with its part, as at a
// take), data kept in another form, and that changes made on the board since the take are replaced.
// Everything of the source is shown as text. The yes names what the dialog showed; when that changed
// meanwhile (409 `changed`), the dialog shows the update again and never updates by itself.
// The tile's instructions for the assistant, when the update brings, changes or takes them out, or
// its project changes under them, get a section of their own: a line diff from the text in force,
// the whole new text, and the unticked box; without the tick the update comes with them switched off.

import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { TakenTile, TileUpdate, TileUpdatePlaybook, TileUpdateScript, TriggerOutcome } from '@tilee/hub/shared';
import { errorSentence, HubError, notWoken, type BoardClient } from '../client.ts';
import { secretsItGets } from '../gallery.ts';
import { formatNumber, language, t } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import { AlertIcon, CheckIcon, CloseIcon, KeyIcon, SpinnerIcon } from './icons.tsx';
import { FollowBox, othersPageSentence, outsidePageSentence, playbookReachSentence, ProjectPart, ShownText } from './Take.tsx';
import { lineDiff } from '../line-diff.ts';
import { joinAnd } from './Tile.tsx';
import { settingsPlace } from '../settings-place.ts';

/** The menu's and the card's word for an update to version `to` (null: a starter, which has no number). */
export function updateLabel(to: number | null): string {
  return to === null ? t('Update…') : t('Update to version {n}…', { n: formatNumber(to) });
}

/** "On your board: version 2", for one of the tiles taken from a card's source; with the tile's title when there are several. */
export function onBoardLine(tile: TakenTile, several: boolean): string {
  if (several) return tile.version === null ? t('On your board as “{title}”', { title: tile.title }) : t('On your board as “{title}”: version {n}', { title: tile.title, n: formatNumber(tile.version) });
  return tile.version === null ? t('On your board') : t('On your board: version {n}', { n: formatNumber(tile.version) });
}

/** Why the update could not be shown or made, in the page's words. */
function updateErrorText(error: unknown): string {
  if (notWoken(error)) return errorSentence(error);
  if (error instanceof HubError) {
    if (error.status === 429) return t('You took many tiles in the last hour, the most there may be. Try again later.');
    switch (error.code) {
      case 'no_source':
        return t('This tile has no record of where it was taken from, so it cannot be updated.');
      case 'nothing_newer':
        return t('This tile has the newest version already.');
      case 'source_gone':
        return t('What this tile was taken from is no longer in the gallery.');
      case 'needs_workspace':
        return t('A tile is updated in a workspace; this board has none.');
      case 'workspace_offline':
        return t('Your workspace is offline. Start it, then try again.');
      case 'take_pending':
        return t('Another tile is being added to your board right now. Try again once it is there.');
      case 'project_in_the_way':
        return t('A project of the same name is in your workspace already, or a request for one waits. Remove or change it in {place}, then take the tile again.', { place: settingsPlace('projects') });
      case 'not_protected':
        return t('This tile runs a project, which needs a workspace with separate users. Your administrator updates it first.');
      default:
        return errorSentence(error);
    }
  }
  return errorSentence(error);
}

/** One script that comes, changes or goes, in words. */
export function scriptLine(script: TileUpdateScript): string {
  const file = script.path;
  switch (`${script.kind}:${script.change}`) {
    case 'refresh:added':
      return t('It gets a refresh script: {file}', { file });
    case 'refresh:changed':
      return t('Its refresh script changes: {file}', { file });
    case 'refresh:removed':
      return t('Its refresh script goes: {file}', { file });
    case 'connect:added':
      return t('It gets a connect script: {file}', { file });
    case 'connect:changed':
      return t('Its connect script changes: {file}', { file });
    case 'connect:removed':
      return t('Its connect script goes: {file}', { file });
    case 'job:added':
      return t('It gets a job script: {file}', { file });
    case 'job:changed':
      return t('Its job script changes: {file}', { file });
    default:
      return t('Its job script goes: {file}', { file });
  }
}

type Phase =
  | { phase: 'loading' }
  | { phase: 'shown'; update: TileUpdate; gets: string[] | null; again: boolean }
  | { phase: 'updating'; update: TileUpdate; gets: string[] | null; installing: boolean }
  | { phase: 'done'; update: TileUpdate }
  | { phase: 'failed'; error: string; update: TileUpdate | null };

interface Props {
  client: BoardClient;
  widget: string;
  /** The tile's title, until the dialog has the hub's answer. */
  title: string;
  onClose: () => void;
  /** After an update that worked. */
  onUpdated?: () => void;
}

export function TileUpdateDialog({ client, widget, title, onClose, onUpdated }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [state, setState] = useState<Phase>({ phase: 'loading' });
  /** The box of the instructions for the assistant: unticked for every update shown. */
  const [follow, setFollow] = useState(false);
  const waiting = useSyncExternalStore(client.subscribe, () => client.getState().taking !== null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      live.current = false;
    };
  }, []);
  const set = (next: Phase) => {
    if (live.current) setState(next);
  };

  /** The update as it is now; `again` when the one shown before changed meanwhile. */
  const load = async (again: boolean) => {
    set({ phase: 'loading' });
    try {
      const update = await client.tileUpdate(widget, language());
      // Which of the secrets its scripts ask for are set already; when that cannot be known, the step names them all.
      const wanted = update.source.wantsSecrets;
      const gets = update.scriptFiles.length === 0 || wanted.length === 0 ? [] : await client.secretNames().then((names) => (names === null ? null : secretsItGets(wanted, names)), () => null);
      if (live.current) setFollow(false);
      set({ phase: 'shown', update, gets, again });
    } catch (error) {
      set({ phase: 'failed', error: updateErrorText(error), update: null });
    }
  };
  // Loaded once when the dialog opens; a changed update loads again from the yes.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    void load(false);
  });

  const yes = async (update: TileUpdate, gets: string[] | null) => {
    set({ phase: 'updating', update, gets, installing: false });
    try {
      // The word on the instructions shown: their SHA-256 with the tick, else no; and the file in force as shown.
      const playbook = update.playbook ? { ...(update.playbook.asked ? { playbook: follow && update.playbook.sha ? update.playbook.sha : 'no' } : {}), playbookBase: update.playbook.base } : {};
      const outcome: TriggerOutcome = await client.updateTile(
        widget,
        { hash: update.hash, base: update.base, ...(update.scriptFiles.length > 0 ? { script: 'seen' as const } : {}), ...(update.project ? { project: update.project.view.digest } : {}), ...playbook },
        language(),
        (project) => {
          if (project === 'installing') set({ phase: 'updating', update, gets, installing: true });
        },
      );
      if (outcome.ok) {
        set({ phase: 'done', update });
        onUpdated?.();
        return;
      }
      // The runner's word: the tile or its instructions changed since it was shown, or it is gone.
      if (outcome.messageSaid?.code === 'update.changed' || outcome.messageSaid?.code === 'update.playbook_changed') {
        await load(true);
        return;
      }
      set({ phase: 'failed', error: outcome.message ? saidText(outcome.message, outcome.messageSaid) : t('The workspace did not answer. Try again in a moment.'), update });
    } catch (error) {
      if (error instanceof HubError && error.code === 'changed') {
        await load(true);
        return;
      }
      set({ phase: 'failed', error: updateErrorText(error), update });
    }
  };

  const shown = state.phase === 'shown' || state.phase === 'updating' || state.phase === 'done' || (state.phase === 'failed' && state.update) ? (state.update as TileUpdate) : null;
  const heading = shown?.title ?? title;
  return (
    <dialog
      ref={ref}
      className={shown && shown.scriptFiles.length > 0 ? 'dialog take-dialog script-dialog tile-update-dialog' : 'dialog take-dialog tile-update-dialog'}
      aria-labelledby={titleId}
      data-testid="tile-update"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === ref.current) ref.current?.close();
      }}
    >
      <div className="dialog-body">
        <header className="dialog-head">
          <div>
            <h2 id={titleId}>{t('Update “{title}”', { title: heading })}</h2>
            {shown && (
              <p className="dialog-lead" data-testid="update-versions">
                {shown.from !== null && shown.to !== null
                  ? t('From version {from} to version {to} of “{source}”.', { from: formatNumber(shown.from), to: formatNumber(shown.to), source: shown.source.title })
                  : t('To the starter “{source}” as it is now.', { source: shown.source.title })}
              </p>
            )}
          </div>
          <button type="button" className="icon-button" aria-label={t('Close')} onClick={() => ref.current?.close()}>
            <CloseIcon size={14} />
          </button>
        </header>
        {state.phase === 'loading' && (
          <p className="field-hint" role="status">
            <SpinnerIcon size={13} /> {t('Asking your workspace what the tile is now…')}
          </p>
        )}
        {state.phase === 'failed' && (
          <p className="form-error" role="alert" data-testid="update-error">
            {state.error}
          </p>
        )}
        {state.phase === 'shown' && state.again && (
          <p className="panel-notice" data-tone="danger" role="alert" data-testid="update-again">
            <AlertIcon size={14} />
            <span>{t('This changed since you looked at it, and nothing was updated. This is the update as it is now: read it again.')}</span>
          </p>
        )}
        {shown && state.phase !== 'done' && <UpdateBody update={shown} gets={state.phase === 'shown' || state.phase === 'updating' ? state.gets : null} />}
        {shown && shown.playbook && state.phase !== 'done' && <UpdatePlaybook playbook={shown.playbook} version={shown.to} follow={follow} onFollow={setFollow} />}
        {state.phase === 'updating' && state.installing && (
          <p className="field-hint" role="status" data-testid="update-installing">
            {t('Installing the packages of its project in your workspace. This can take some minutes; the tile follows.')}
          </p>
        )}
        {state.phase === 'done' && (
          <p className="gallery-added" role="status" data-testid="update-done">
            <CheckIcon size={13} />
            <span>{state.update.to !== null ? t('Updated to version {n}.', { n: formatNumber(state.update.to) }) : t('Updated.')}</span>
          </p>
        )}
        <footer className="dialog-foot">
          {state.phase === 'done' ? (
            <button type="button" className="button button-primary" autoFocus onClick={() => ref.current?.close()}>
              {t('Close')}
            </button>
          ) : (
            <>
              <button type="button" className="button" onClick={() => ref.current?.close()}>
                {t('Cancel')}
              </button>
              {(state.phase === 'shown' || state.phase === 'updating') && (
                <button type="button" className="button button-primary" disabled={state.phase === 'updating' || waiting} onClick={() => void yes(state.update, state.gets)}>
                  {state.phase === 'updating' && <SpinnerIcon size={13} />}
                  {t('Update')}
                </button>
              )}
            </>
          )}
        </footer>
      </div>
    </dialog>
  );
}

/** What the update changes, in words, and another's scripts to read. */
function UpdateBody({ update, gets }: { update: TileUpdate; gets: string[] | null }) {
  const source = update.source;
  const by = source.gallery ? source.by.name : source.starter ? '' : source.by.name;
  const lines: string[] = [];
  if (update.page) lines.push(t('Its page changes.'));
  for (const script of update.scripts) lines.push(scriptLine(script));
  if (update.secretsAdded.length > 0) lines.push(t('It newly asks for {names}.', { names: joinAnd(update.secretsAdded) }));
  if (update.secretsRemoved.length > 0) lines.push(t('It no longer asks for {names}.', { names: joinAnd(update.secretsRemoved) }));
  if (update.hostsAdded.length > 0) lines.push(t('Its scripts newly contact {hosts}.', { hosts: joinAnd(update.hostsAdded) }));
  if (update.playbook?.change === 'added') lines.push(t('It brings instructions for your assistant.'));
  if (update.playbook?.change === 'changed') lines.push(t('Its instructions for your assistant change.'));
  if (update.playbook?.change === 'removed') lines.push(t('It no longer brings instructions for your assistant.'));
  if (update.project) lines.push(update.project.change === 'added' ? t('It sets up the project {name} in your workspace.', { name: update.project.view.name }) : t('It changes the project {name} in your workspace.', { name: update.project.view.name }));
  if (lines.length === 0) lines.push(t('Its page and its scripts stay as they are; only its settings change.'));
  const scripts = update.scriptFiles;
  const changesId = useId();
  const filesId = useId();
  return (
    <>
      <section className="share-section" aria-label={t('What it is now')} data-testid="update-source">
        <p className="tile-update-source">
          <strong>{source.title}</strong>
          {by && <span className="field-hint"> · {t('by {name}', { name: by })}</span>}
        </p>
        {source.description && <p className="field-hint">{source.description}</p>}
      </section>
      <section className="share-section" aria-labelledby={changesId}>
        <h3 id={changesId} className="share-heading">
          {t('What changes')}
        </h3>
        <ul className="script-notes" data-testid="update-changes">
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
          {update.dataVersion && (
            <li data-testid="update-data-version">
              {t('This version expects its data in a newer form (version {version}, now {now}). It may not show your current data correctly.', { version: formatNumber(update.dataVersion.to), now: formatNumber(update.dataVersion.from) })}
            </li>
          )}
          <li>{t('It keeps its name, its place on the board, its data, its secrets and who it is shared with.')}</li>
        </ul>
      </section>
      {update.edited && (
        <p className="panel-notice" data-tone="danger" role="note" data-testid="update-edited">
          <AlertIcon size={14} />
          <span>{t('This tile was changed on your board since you took it. The update replaces those changes; the tile’s history keeps them.')}</span>
        </p>
      )}
      {update.project && <ProjectPart project={update.project.view} by={source.by.name} gallery={source.gallery ? (source.gallery.host ?? '') : null} />}
      {scripts.length > 0 && (
        <>
          <p className="dialog-lead" data-testid="script-sentence">
            {source.gallery ? outsidePageSentence(source.by.name) : othersPageSentence(source.by.name)}{' '}
            {source.gallery && !source.by.name
              ? source.contacts.length > 0
                ? t('This tile brings a script by someone outside this server. It runs in your workspace and contacts {hosts}.', { hosts: joinAnd(source.contacts) })
                : t('This tile brings a script by someone outside this server. It runs in your workspace; no address it contacts can be read from it.')
              : source.contacts.length > 0
                ? t('This tile brings a script by {name}. It runs in your workspace and contacts {hosts}.', { name: source.by.name, hosts: joinAnd(source.contacts) })
                : t('This tile brings a script by {name}. It runs in your workspace; no address it contacts can be read from it.', { name: source.by.name })}
          </p>
          <ul className="script-notes" data-testid="script-notes">
            <li>
              {source.contacts.length > 0
                ? t('These addresses are what could be read in the script’s text: while it runs, it can put together others and contact them too.')
                : t('While it runs, it can put addresses together and contact them.')}
            </li>
            <li>{t('Like every script of your tiles, it can also read and change your workspace’s database and its file space, and read your repository.')}</li>
            {gets !== null && gets.length > 0 && (
              <li data-testid="script-secrets">
                <KeyIcon size={12} /> {t('It will get your {names} from its first run.', { names: joinAnd(gets) })}
              </li>
            )}
            {gets === null && source.wantsSecrets.length > 0 && (
              <li data-testid="script-secrets">
                <KeyIcon size={12} /> {t('It will get your {names} if you have set them.', { names: joinAnd(source.wantsSecrets) })}
              </li>
            )}
          </ul>
          <section className="share-section" aria-labelledby={filesId}>
            <h3 id={filesId} className="share-heading">
              {t('Its script#files')}
            </h3>
            <p className="share-hint">{t('Read it before you update the tile: this is the code that will run.')}</p>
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
    </>
  );
}

/**
 * What the update does to the tile's instructions for the assistant: in words, a line diff from the
 * text in force (or kept while off) to the new one, the whole new text, and the box when the
 * person's word is asked.
 */
function UpdatePlaybook({ playbook, version, follow, onFollow }: { playbook: TileUpdatePlaybook; version: number | null; follow: boolean; onFollow: (follow: boolean) => void }) {
  const headingId = useId();
  const { change, before, after } = playbook;
  const sentence =
    change === 'added'
      ? t('This version brings instructions for your assistant, from the gallery shared with everyone, reviewed there.')
      : change === 'changed'
        ? t('This version changes the instructions for your assistant, from the gallery shared with everyone, reviewed there. First what changes, then the whole new text.')
        : change === 'removed'
          ? playbook.editedByBuilder
            ? t('This version has no instructions for your assistant any more. Your builder changed the ones you have, so they stay, as your own.')
            : t('This version has no instructions for your assistant any more: the update takes them out.')
          : t('Its project changes, and the instructions for your assistant act through it: say again whether your assistant follows them.');
  return (
    <section className="share-section" aria-labelledby={headingId} data-testid="update-playbook" data-change={change ?? 'reask'}>
      <h3 id={headingId} className="share-heading">
        {t('Instructions for your assistant')}
      </h3>
      <p className="share-hint">{sentence}</p>
      {playbook.editedByBuilder && change !== 'removed' && (
        <p className="panel-notice" data-tone="danger" role="note" data-testid="update-playbook-edited">
          <AlertIcon size={14} />
          <span>{t('Your builder changed the instructions you have, or wrote them: they are your own. The update replaces them with the gallery’s text; the tile’s history keeps them.')}</span>
        </p>
      )}
      {playbook.asked && <p className="share-hint">{playbookReachSentence()}</p>}
      {before !== null && after !== null && before !== after && (
        <pre className="code-file-text playbook-text playbook-diff" tabIndex={0} aria-label={t('What changes in the instructions')} data-testid="update-playbook-diff">
          {lineDiff(before, after).map((line, index) => (
            <span key={index} className="playbook-diff-line" data-kind={line.kind}>
              <span className="playbook-diff-mark" aria-label={line.kind === 'added' ? t('new line') : line.kind === 'removed' ? t('line taken out') : undefined}>
                {line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ' '}
              </span>
              <ShownText text={line.text} />
            </span>
          ))}
        </pre>
      )}
      {after !== null && (
        <>
          <p className="share-hint">{version !== null ? t('The whole new text, version {version}:', { version: formatNumber(version) }) : t('The whole new text:')}</p>
          <pre className="code-file-text playbook-text" tabIndex={0} aria-label={t('Instructions for your assistant')} data-testid="update-playbook-text">
            <ShownText text={after} />
          </pre>
        </>
      )}
      {playbook.asked && (
        <>
          <FollowBox follow={follow} onFollow={onFollow} />
          {!follow && <p className="field-hint">{t('Without the tick the tile is updated and the instructions come switched off; you can switch them on later in its menu.')}</p>}
        </>
      )}
    </section>
  );
}
