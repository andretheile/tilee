// A copy as it would be offered: live with its example, its facts and what goes with it, its files folded, and what has
// to change first. A new version is told as what changed since the one offered last.

import { useState } from 'react';
import { AlertIcon, KeyIcon, PlugIcon, WrenchIcon } from '../parts/icons.tsx';
import { joinAnd, PreviewFrame } from '../tile/index.ts';
import { t } from '../i18n/index.ts';
import { Hosts, MainPackage, PackagesList } from '../parts/ProjectParts.tsx';
import type { CopyChanges, EntryProjectView, LibraryProblem, PreparedOffer } from '../server/index.ts';
import { OfferFile } from './OfferFile.tsx';
import { ProblemList } from './ProblemList.tsx';
import { PLAYBOOK_FILE } from './rules.ts';
import { BuilderWorks } from './Stage.tsx';
import { useSurroundings } from './surroundings.ts';
import { scriptLine } from './take-words.ts';

interface Props {
  offer: PreparedOffer;
  /** The tile's title, until the copy has one. */
  title: string;
  /** The copy changed while it was shown. */
  changed: boolean;
  /** The builder is at it. */
  working: boolean;
  /** The copy live with its example is folded at first (in the chat), and made only once opened. */
  folded: boolean;
  onFix: () => void;
  /** Told instead of the copy itself, for a new version. */
  changes?: CopyChanges;
}

export function CopyView({ offer, title, changed, working, folded, onFix, changes }: Props) {
  const { problems, warnings } = offer;
  return (
    <div className="copy-view">
      {changed && (
        <p className="panel-notice" data-tone="muted" role="status">
          <AlertIcon size={14} />
          <span>{t('The copy has just changed. Take another look.')}</span>
        </p>
      )}
      {changes ? <Changes changes={changes} /> : folded ? <FoldedCard offer={offer} title={title} /> : <CopyCard offer={offer} title={title} />}
      {offer.project && <OfferProject project={offer.project} />}
      {offer.files.some((file) => file.path === PLAYBOOK_FILE) && (
        <p className="field-hint" data-testid="copy-playbook">
          {t('Others only get the instructions for the assistant (playbook.md) through the gallery for everyone.')}
        </p>
      )}
      {problems.length > 0 && <Problems problems={problems} working={working} onFix={onFix} />}
      {warnings.length > 0 && (
        <div className="offer-warnings">
          <p className="copy-subhead">{t('Worth a look')}</p>
          <ProblemList problems={warnings} />
          <p className="share-hint">{t('Only hints. You can still offer it.')}</p>
        </div>
      )}
      <details className="copy-files" data-testid="copy-files">
        <summary>{changes ? t('Look at every file') : t('Every file of the copy')}</summary>
        {offer.files.map((file) => (
          <OfferFile key={file.path} file={file} problems={problems} />
        ))}
      </details>
    </div>
  );
}

/** The copy live with its example, and its facts. */
function CopyCard({ offer, title }: Pick<Props, 'offer' | 'title'>) {
  const { tokens } = useSurroundings();
  /** Where the preview puts "Try it": below it, but before the frame in the page. */
  const [trySlot, setTrySlot] = useState<HTMLElement | null>(null);
  return (
    <div className="copy-card">
      <div className="tile offer-preview">
        {offer.preview !== null && <PreviewFrame key={offer.shown} url={offer.preview} name={offer.widget} example={offer.example} title={offer.title || title} tokens={tokens} tryIn={trySlot} />}
      </div>
      <div className="offer-facts">
        <p className="gallery-card-title">{offer.title || title}</p>
        {offer.description && <p className="offer-description">{offer.description}</p>}
        <ul className="gallery-facts">
          {offer.hasScript && offer.contacts.length > 0 && (
            <li>
              <PlugIcon size={11} /> {t('Data from {hosts}', { hosts: joinAnd(offer.contacts) })}
            </li>
          )}
          {offer.wantsSecrets.map((secret) => (
            <li key={secret}>
              <KeyIcon size={11} /> {t('Needs {name}', { name: secret })}
            </li>
          ))}
        </ul>
        <div className="preview-try-slot offer-try" ref={setTrySlot} />
      </div>
    </div>
  );
}

function FoldedCard({ offer, title }: Pick<Props, 'offer' | 'title'>) {
  const [open, setOpen] = useState(false);
  return (
    <details className="copy-live" data-testid="copy-live" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{t('This is the copy others get: {title}', { title: offer.title || title })}</summary>
      {open && <CopyCard offer={offer} title={title} />}
    </details>
  );
}

function OfferProject({ project }: { project: EntryProjectView }) {
  return (
    <div className="offer-project" data-testid="offer-project">
      <p className="field-hint">
        {t('Your project {name} goes with it. Others have to allow it.', { name: project.name })}
      </p>
      <MainPackage p={project} />
      <p className="field-hint">{t('Packages from PyPI, each one checked (by its hash): {n} in total', { n: String(project.packages.length) })}</p>
      <PackagesList packages={project.packages} />
      <Hosts hosts={project.hosts} />
      {project.purpose && <p className="field-hint">{t('Purpose, as others read it: {purpose}', { purpose: project.purpose })}</p>}
    </div>
  );
}

/** Why it cannot be offered as it is, and the way to have it changed. */
function Problems({ problems, working, onFix }: { problems: readonly LibraryProblem[] } & Pick<Props, 'working' | 'onFix'>) {
  return (
    <div className="offer-problems" data-testid="copy-problems">
      <p className="copy-subhead">{t('This has to change first')}</p>
      <ProblemList problems={problems} />
      <p className="share-hint">{t('The builder can change this for you.')}</p>
      <ChangeTheCopy working={working} onAsk={onFix} />
    </div>
  );
}

/** Has the builder change the copy, or says that it is at it. */
export function ChangeTheCopy({ working, onAsk }: { working: boolean; onAsk: () => void }) {
  if (working) return <BuilderWorks>{t('The builder is changing the copy.')}</BuilderWorks>;
  return (
    <button type="button" className="button" onClick={onAsk}>
      <WrenchIcon size={13} />
      {t('Ask the builder to change the copy')}
    </button>
  );
}

function Changes({ changes }: { changes: CopyChanges }) {
  return (
    <>
      <p className="copy-subhead">{t('Changes since version {version}:', { version: changes.since })}</p>
      <ul className="script-notes" data-testid="copy-changes">
        {changeLines(changes).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </>
  );
}

/** What a new copy changes against the version offered last, in words, as the window of an update tells it. */
function changeLines(changes: CopyChanges): string[] {
  const { page, card, example, scripts, secretsAdded, secretsRemoved, playbook, hostsAdded, dataVersion } = changes;
  const lines: string[] = [];
  if (page) lines.push(t('Its page changes.'));
  if (card) lines.push(t('Title or description'));
  if (example) lines.push(t('The example data'));
  lines.push(...scripts.map(scriptLine));
  if (secretsAdded.length > 0) lines.push(t('New keys: {names}.', { names: joinAnd(secretsAdded) }));
  if (secretsRemoved.length > 0) lines.push(t('Keys no longer needed: {names}.', { names: joinAnd(secretsRemoved) }));
  if (playbook) lines.push(t('The instructions for the assistant'));
  if (hostsAdded.length > 0) lines.push(t('New addresses: {hosts}.', { hosts: joinAnd(hostsAdded) }));
  if (dataVersion) lines.push(t('The data has a new form (version {version}, before {before}).', { version: dataVersion.to, before: dataVersion.from }));
  if ([...scripts, ...secretsAdded, ...secretsRemoved, ...hostsAdded].length === 0) lines.push(t('Scripts, keys and addresses stay the same.'));
  if (lines.length === 1 && !(page || card || example || dataVersion || playbook)) lines.unshift(t('Only the settings change.'));
  return lines;
}
