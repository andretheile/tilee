// The step before a take. Another person's entry, with a script or without, is taken only from here: it says in one
// sentence who wrote its page and that a widget's page can pass on what is put into it, and offers to read that page. For
// an entry with a script it shows the script's files in full, what can be read of what it contacts, what else a script
// can reach, and which of the taker's secrets it gets from its first run. An entry that goes with a project of packages
// shows that first, also one's own. An idea of the gallery shared with everyone that brings instructions for the
// assistant shows their whole text, with an unticked box.

import { useId, useRef, useState } from 'react';
import { CloseButton } from '../components/CloseButton.tsx';
import { AlertIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';
import { ShownText } from '../parts/ShownText.tsx';
import type { LibraryEntryFull, LibraryFile } from '../server/index.ts';
import { useWindow } from '../windows.ts';
import { TakeInstructions } from './Instructions.tsx';
import { madeForPeople, needsScriptStep, pageFile, scriptFiles } from './needs.ts';
import { ScriptFiles, ScriptNotes, scriptSentence } from './ScriptParts.tsx';
import { onBoardLine } from './take-words.ts';
import { TakenProject } from './TakenProject.tsx';
import { playbookSentence, whoseSentence } from './words.ts';

interface Props {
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

export function TakeDialog({ entry, gets, changed, waiting, label, onCancel, onTake }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useWindow(ref);
  const withScript = needsScriptStep(entry);
  const [follow, setFollow] = useState(false);
  const { instructions } = entry;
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
            <Sentences entry={entry} withScript={withScript} />
          </div>
          <CloseButton onClick={() => ref.current?.close()} />
        </header>
        {changed && (
          <p className="panel-notice" data-tone="danger" role="alert" data-testid="script-changed">
            <AlertIcon size={14} />
            <span>{t('Its owner changed it since you looked at it, and nothing was taken. This is it as it is now: read it again.')}</span>
          </p>
        )}
        {entry.project && <TakenProject project={entry.project} from={entry} />}
        {withScript && (
          <>
            <ScriptNotes of={entry} gets={gets} />
            <ScriptFiles files={scriptFiles(entry.files)} hint={t('Read it before you take it: this is the code that will run.')} />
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

/** What there is to know of it before any of its files. */
function Sentences({ entry, withScript }: { entry: LibraryEntryFull; withScript: boolean }) {
  const onBoard = entry.onBoard ?? [];
  return (
    <>
      <p className="dialog-lead" data-testid="take-sentence">
        {whoseSentence(entry)}
      </p>
      {onBoard.length > 0 && (
        // Taking it again makes a second tile beside the one there; an update is in that tile's menu.
        <div data-testid="take-on-board">
          {onBoard.map((tile) => (
            <p key={tile.widget} className="dialog-lead">
              {onBoardLine(tile, onBoard.length > 1)}
            </p>
          ))}
        </div>
      )}
      {entry.playbook && !entry.instructions && (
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
          {scriptSentence(entry)}
        </p>
      )}
    </>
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
