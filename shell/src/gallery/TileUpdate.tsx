// Updating a taken tile to the newest version of what it was taken from, from the tile's menu, a notice or the gallery's
// card, never by itself. The window says in words what changes before the yes: from which version to which, the source's
// title and description now, the page, each script that comes, changes or goes (with what a take shows of another
// person's script), secrets it newly asks for or stops asking for, hosts newly contacted, a project of packages it sets
// up or changes, data kept in another form, and what becomes of changes made on the board since the take (OwnChanges.tsx).
// Everything of the source is shown as text.

import { useId, useRef } from 'react';
import { CloseButton } from '../components/CloseButton.tsx';
import { AlertIcon, CheckIcon, SpinnerIcon, WrenchIcon } from '../components/icons.tsx';
import { formatNumber, t } from '../i18n/index.ts';
import type { Changes, TileUpdate } from '../server/index.ts';
import { joinAnd } from '../tile-names.ts';
import { useWindow } from '../windows.ts';
import { UpdateInstructions } from './Instructions.tsx';
import { ChangesGo, OwnChanges } from './OwnChanges.tsx';
import { ScriptFiles, ScriptNotes, scriptSentence } from './ScriptParts.tsx';
import { useSurroundings } from './surroundings.ts';
import { scriptLine } from './take-words.ts';
import { TakenProject } from './TakenProject.tsx';
import { useTaking } from './taking.ts';
import { useUpdate, type Phase } from './use-update.ts';
import { whoseSentence } from './words.ts';

interface Props {
  widget: string;
  /** The tile's title, until the hub has answered. */
  title: string;
  onClose: () => void;
  /** After an update that worked. */
  onUpdated?: () => void;
}

export function TileUpdateDialog({ widget, title, onClose, onUpdated }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const { state, follow, setFollow, keeps, setKeeps, yes, builder, combine } = useUpdate(widget, onUpdated);
  const { noBuilder } = useSurroundings();
  const waiting = useTaking();
  useWindow(ref);
  const close = () => ref.current?.close();
  const shown = state.phase === 'loading' ? null : state.update;
  const ahead = state.phase !== 'done';
  const merge = shown?.merge ?? null;
  /** Both changed the same, and the person has not said that theirs may go: there is nothing to say yes to yet. */
  const open = keeps && merge !== null && merge.tile === null;
  return (
    <dialog
      ref={ref}
      className={shown && shown.scriptFiles.length > 0 ? 'dialog take-dialog script-dialog tile-update-dialog' : 'dialog take-dialog tile-update-dialog'}
      aria-labelledby={titleId}
      data-testid="tile-update"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === ref.current) close();
      }}
    >
      <div className="dialog-body">
        <header className="dialog-head">
          <div>
            <h2 id={titleId}>{t('Update “{title}”', { title: shown?.title ?? title })}</h2>
            {shown && (
              <p className="dialog-lead" data-testid="update-versions">
                {shown.from !== null && shown.to !== null
                  ? t('From version {from} to version {to} of “{source}”.', { from: formatNumber(shown.from), to: formatNumber(shown.to), source: shown.source.title })
                  : t('To the starter “{source}” as it is now.', { source: shown.source.title })}
              </p>
            )}
          </div>
          <CloseButton onClick={close} />
        </header>
        <Standing state={state} />
        {shown && ahead && <Source of={shown.source} />}
        {shown && merge && ahead && <OwnChanges update={shown} merge={merge} keeps={keeps} onKeeps={setKeeps} builder={builder} busy={state.phase === 'updating'} onEscape={close} />}
        {shown && ahead && !open && <UpdateBody update={shown} changes={(keeps && merge?.tile?.changes) || shown} keeps={keeps && merge !== null} gets={'gets' in state ? state.gets : null} />}
        {shown?.playbook && ahead && !open && <UpdateInstructions playbook={shown.playbook} version={shown.to} follow={follow} onFollow={setFollow} />}
        {state.phase === 'updating' && state.installing && (
          <p className="field-hint" role="status" data-testid="update-installing">
            {t('Installing the packages of its project. This can take some minutes; the tile follows.')}
          </p>
        )}
        {state.phase === 'done' && (
          <>
            <p className="gallery-added" role="status" data-testid="update-done">
              <CheckIcon size={13} />
              <span>{state.update.to !== null ? t('Updated to version {n}.', { n: formatNumber(state.update.to) }) : t('Updated.')}</span>
            </p>
            {state.update.edited && (
              <p className="field-hint" data-testid="update-way-back">
                {keeps && merge ? t('Your changes are still in it. The tile’s history has it as it was before, if you want it back.') : t('The tile’s history has it as it was before, if you want it back.')}
              </p>
            )}
          </>
        )}
        <footer className="dialog-foot">
          {state.phase === 'done' ? (
            <button type="button" className="button button-primary" autoFocus onClick={close}>
              {t('Close')}
            </button>
          ) : (
            <>
              <button type="button" className="button" onClick={close}>
                {open && builder.working ? t('Close') : t('Cancel')}
              </button>
              {state.phase === 'shown' && open && !noBuilder && !builder.working && (
                <button type="button" className="button button-primary" onClick={() => combine(state.update)}>
                  <WrenchIcon size={13} />
                  {merge.laidOut ? t('Ask the builder again') : t('Have the builder combine them')}
                </button>
              )}
              {(state.phase === 'shown' || state.phase === 'updating') && !open && (
                <button type="button" className="button button-primary" disabled={state.phase === 'updating' || waiting} onClick={() => void yes(state.update, state.gets)}>
                  {state.phase === 'updating' && <SpinnerIcon size={13} />}
                  {merge && !keeps ? t('Update without my changes') : t('Update')}
                </button>
              )}
            </>
          )}
        </footer>
      </div>
    </dialog>
  );
}

/** What stands above the update: that it is looked for, why it is not there, or that it is another one now. */
function Standing({ state }: { state: Phase }) {
  if (state.phase === 'loading') {
    return (
      <p className="field-hint" role="status">
        <SpinnerIcon size={13} /> {t('Looking at what the tile is now…')}
      </p>
    );
  }
  if (state.phase === 'failed') {
    return (
      <p className="form-error" role="alert" data-testid="update-error">
        {state.error}
      </p>
    );
  }
  if (state.phase !== 'shown' || !state.again) return null;
  return (
    <p className="panel-notice" data-tone="danger" role="alert" data-testid="update-again">
      <AlertIcon size={14} />
      <span>{t('This changed since you looked at it, and nothing was updated. This is the update as it is now: read it again.')}</span>
    </p>
  );
}

type OfFiles = Pick<Changes, 'page' | 'scripts' | 'secretsAdded' | 'secretsRemoved' | 'hostsAdded' | 'dataVersion'>;

/** What the update changes, in words. `changes`: what of the tile's own files. */
function changesOf(update: TileUpdate, changes: OfFiles): string[] {
  const lines: string[] = [];
  if (changes.page) lines.push(t('Its page changes.'));
  for (const script of changes.scripts) lines.push(scriptLine(script));
  if (changes.secretsAdded.length > 0) lines.push(t('It newly asks for {names}.', { names: joinAnd(changes.secretsAdded) }));
  if (changes.secretsRemoved.length > 0) lines.push(t('It no longer asks for {names}.', { names: joinAnd(changes.secretsRemoved) }));
  if (changes.hostsAdded.length > 0) lines.push(t('Its scripts newly contact {hosts}.', { hosts: joinAnd(changes.hostsAdded) }));
  if (update.playbook?.change === 'added') lines.push(t('It brings instructions for your assistant.'));
  if (update.playbook?.change === 'changed') lines.push(t('Its instructions for your assistant change.'));
  if (update.playbook?.change === 'removed') lines.push(t('It no longer brings instructions for your assistant.'));
  if (update.project) lines.push(update.project.change === 'added' ? t('It sets up the project {name}.', { name: update.project.view.name }) : t('It changes the project {name}.', { name: update.project.view.name }));
  if (lines.length === 0) lines.push(t('Its page and its scripts stay as they are; only its settings change.'));
  return lines;
}

function Source({ of: source }: { of: TileUpdate['source'] }) {
  const by = source.gallery || !source.starter ? source.by.name : '';
  return (
    <section className="share-section" aria-label={t('What it is now')} data-testid="update-source">
      <p className="tile-update-source">
        <strong>{source.title}</strong>
        {by && <span className="field-hint"> {t('by {name}', { name: by })}</span>}
      </p>
      {source.description && <p className="field-hint">{source.description}</p>}
    </section>
  );
}

interface BodyProps {
  update: TileUpdate;
  /** What of the tile's own files. */
  changes: OfFiles;
  /** The person's own changes stay in it. */
  keeps: boolean;
  gets: string[] | null;
}

/** The update as it would be made, with another's scripts to read. */
function UpdateBody({ update, changes, keeps, gets }: BodyProps) {
  const { source } = update;
  const { dataVersion } = changes;
  /** With the person's own changes in the tile, a script that only they changed stays as it is. */
  const scripts = update.scriptFiles.filter(({ path }) => changes.scripts.some((script) => script.path === path));
  const changesId = useId();
  return (
    <>
      <section className="share-section" aria-labelledby={changesId}>
        <h3 id={changesId} className="share-heading">
          {t('What changes')}
        </h3>
        <ul className="script-notes" data-testid="update-changes">
          {changesOf(update, changes).map((line) => (
            <li key={line}>{line}</li>
          ))}
          {dataVersion && (
            <li data-testid="update-data-version">
              {t('This version expects its data in a newer form (version {version}, now {now}). It may not show your current data correctly.', { version: formatNumber(dataVersion.to), now: formatNumber(dataVersion.from) })}
            </li>
          )}
          <li>{t('It keeps its name, its place on the board, its data, its keys and who it is shared with.')}</li>
        </ul>
      </section>
      {update.edited && !update.merge && <ChangesGo />}
      {update.project && <TakenProject project={update.project.view} from={source} />}
      {scripts.length > 0 && (
        <>
          <p className="dialog-lead" data-testid="script-sentence">
            {whoseSentence(source)} {scriptSentence(source)}
          </p>
          <ScriptNotes of={source} gets={gets} />
          <ScriptFiles files={scripts} hint={keeps ? t('Read it before you update the tile: this is the code that will run, with what you changed in it.') : t('Read it before you update the tile: this is the code that will run.')} />
        </>
      )}
    </>
  );
}
