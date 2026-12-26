// A copy as it would be offered: live with its example, its facts and what goes with it, its files folded, and what has
// to change first. A new version is told as what changed since the one offered last.

import { useState } from 'react';
import { AlertIcon, KeyIcon, PlugIcon, WrenchIcon } from '../components/icons.tsx';
import { PreviewFrame } from '../components/Preview.tsx';
import { t } from '../i18n/index.ts';
import { Hosts, MainPackage, PackagesList } from '../parts/ProjectParts.tsx';
import type { CopyChanges, EntryProjectView, LibraryProblem, PreparedOffer } from '../server/index.ts';
import { PLAYBOOK_FILE } from '../shared/index.ts';
import { joinAnd } from '../tile-names.ts';
import { OfferFile } from './OfferFile.tsx';
import { ProblemList } from './ProblemList.tsx';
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
          <span>{t('The copy changed since it was shown. This is the copy as it is now: look at it again before you offer it.')}</span>
        </p>
      )}
      {changes ? <Changes changes={changes} /> : folded ? <FoldedCard offer={offer} title={title} /> : <CopyCard offer={offer} title={title} />}
      {offer.project && <OfferProject project={offer.project} />}
      {offer.files.some((file) => file.path === PLAYBOOK_FILE) && (
        <p className="field-hint" data-testid="copy-playbook">
          {t('It brings its instructions for the assistant (playbook.md), which you can read below with every file. Others get them only through the gallery shared with everyone: a take from this server’s gallery leaves them out.')}
        </p>
      )}
      {problems.length > 0 && <Problems problems={problems} working={working} onFix={onFix} />}
      {warnings.length > 0 && (
        <div className="offer-warnings">
          <p className="copy-subhead">{t('Worth a look')}</p>
          <ProblemList problems={warnings} />
          <p className="share-hint">{t('These stop nothing: you can offer it as it is.')}</p>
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
              <PlugIcon size={11} /> {t('Gets its data from {hosts}', { hosts: joinAnd(offer.contacts) })}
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
      <summary>{t('The copy as others get it: {title}', { title: offer.title || title })}</summary>
      {open && <CopyCard offer={offer} title={title} />}
    </details>
  );
}

function OfferProject({ project }: { project: EntryProjectView }) {
  return (
    <div className="offer-project" data-testid="offer-project">
      <p className="field-hint">
        {t('It goes with your project {name}, as you have it now: whoever takes the tile is shown this, and on their yes it is set up for them.', { name: project.name })}
      </p>
      <MainPackage p={project} />
      <p className="field-hint">{t('Packages from PyPI, each checked against its hash: {n} in all', { n: String(project.packages.length) })}</p>
      <PackagesList packages={project.packages} />
      <Hosts hosts={project.hosts} />
      {project.purpose && <p className="field-hint">{t('What it is for, as others will read it: {purpose}', { purpose: project.purpose })}</p>}
    </div>
  );
}

/** Why it cannot be offered as it is, and the way to have it changed. */
function Problems({ problems, working, onFix }: { problems: readonly LibraryProblem[] } & Pick<Props, 'working' | 'onFix'>) {
  return (
    <div className="offer-problems" data-testid="copy-problems">
      <p className="copy-subhead">{t('What has to change first')}</p>
      <ProblemList problems={problems} />
      <p className="share-hint">{t('Nobody can wave these through: the builder changes the copy, and you look at it again.')}</p>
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
      <p className="copy-subhead">{t('What changed since version {version}:', { version: changes.since })}</p>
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
  if (card) lines.push(t('Its title or description changes.'));
  if (example) lines.push(t('Its made-up example data changes.'));
  lines.push(...scripts.map(scriptLine));
  if (secretsAdded.length > 0) lines.push(t('It newly asks for {names}.', { names: joinAnd(secretsAdded) }));
  if (secretsRemoved.length > 0) lines.push(t('It no longer asks for {names}.', { names: joinAnd(secretsRemoved) }));
  if (playbook) lines.push(t('Its instructions for the assistant change.'));
  if (hostsAdded.length > 0) lines.push(t('Its scripts newly contact {hosts}.', { hosts: joinAnd(hostsAdded) }));
  if (dataVersion) lines.push(t('It keeps its data in a newer form (version {version}, before {before}).', { version: dataVersion.to, before: dataVersion.from }));
  if ([...scripts, ...secretsAdded, ...secretsRemoved, ...hostsAdded].length === 0) lines.push(t('Its scripts, the keys it asks for and the addresses it contacts stay as they are.'));
  if (lines.length === 1 && !(page || card || example || dataVersion || playbook)) lines.unshift(t('Only its settings change.'));
  return lines;
}
