// Proposing an entry for the gallery for everyone: the card of the idea, filled in with last time's when there was a
// proposal, else with the tile's title and text and the person's name to be credited by. The idea's version is the hub's,
// never typed; when the gallery has a newer one than the hub knew, the person is told what theirs takes the place of, and
// proposes it once more. What the project is for, for a tile whose project goes with it. Then the proposal's consent, and one button
// that makes the folder and proposes exactly it.

import { useState } from 'react';
import { AlertIcon, SpinnerIcon } from '../parts/icons.tsx';
import { useAccount } from '../entry/index.ts';
import { t } from '../i18n/index.ts';
import { HubError, type ContributionProject, type LibraryEntryFull, type LibraryFile, type LibraryProblem } from '../server/index.ts';
import { EveryoneConsent } from './Consents.tsx';
import { ChangeTheCopy } from './CopyView.tsx';
import { cardReady, cardText, firstCard, ideaOf, nextVersion, proposalError, type NextVersion } from './idea-card.ts';
import { IdeaCardFields } from './IdeaCardFields.tsx';
import { OfferFile } from './OfferFile.tsx';
import { ProblemList } from './ProblemList.tsx';
import { PurposeFields, usePurpose } from './ProjectPurpose.tsx';
import { propose } from './proposals.ts';
import { isPinFault } from './requests.ts';
import { Failed } from './Stage.tsx';

interface Props {
  entry: LibraryEntryFull;
  /** Why the proposal of the version just offered did not go; null: it did, or none was made. */
  carried: unknown;
  /** The builder is at the copy. */
  working: boolean;
  onPin: () => void;
  /** The gallery's side changed: the entry is loaded again. */
  onStale: () => void;
}

/** What the gallery would not take, with the files at fault. */
interface Refused {
  problems: readonly LibraryProblem[];
  files: readonly LibraryFile[];
}

function refusedIdea(failure: unknown): Refused | null {
  if (!(failure instanceof HubError) || failure.code !== 'not_shareable' || !Array.isArray(failure.details.problems)) return null;
  const project = failure.details.project as ContributionProject | null | undefined;
  const files = Array.isArray(failure.details.files) ? (failure.details.files as LibraryFile[]) : [];
  // The project's folder with the tile's, by its path in the gallery, as its problems name it.
  const projectFiles = project && Array.isArray(project.files) ? project.files.map(({ path, content }) => ({ path: `projects/${project.name}/${path}`, content })) : [];
  return { problems: failure.details.problems as LibraryProblem[], files: [...files, ...projectFiles] };
}

export function EveryoneForm({ entry, carried, working, onPin, onStale }: Props) {
  const myName = useAccount()?.user.name ?? '';
  const card = entry.proposalCard ?? null;
  const [text, setText] = useState(() => (card ? cardText(card) : firstCard(entry, myName)));
  const purpose = usePurpose(entry);
  const [agreed, setAgreed] = useState(false);
  const [sending, setSending] = useState(false);
  /** The version that the gallery asks for, by the name that it was asked with. */
  const [next, setNext] = useState<NextVersion | null>(() => nextVersion(carried, text.name));
  const [error, setError] = useState<string | null>(() => (carried && !next ? proposalError(carried) : null));
  const [refused, setRefused] = useState<Refused | null>(null);

  const raised = next?.name === text.name ? next : null;
  const version = raised?.version ?? (card?.name === text.name ? card.version : 1);

  const failed = (failure: unknown) => {
    if (purpose.refused(failure)) return;
    const idea = refusedIdea(failure);
    if (idea) return setRefused(idea);
    const higher = nextVersion(failure, text.name);
    if (higher) return setNext(higher);
    setError(proposalError(failure));
    if (failure instanceof HubError && failure.code === 'name_fixed') onStale();
  };
  // Once it went, the gallery's news bring the proposal into the stage.
  const send = async () => {
    setSending(true);
    setError(null);
    setRefused(null);
    purpose.clear();
    await propose(entry.id, { ...ideaOf(text, version, entry), ...purpose.body }).catch(failed);
    setSending(false);
  };

  return (
    <div className="copy-everyone">
      <p className="share-hint">
        {t('The copy in this server’s gallery goes, with the card below. This server’s administrator looks at it first.')}
        {version > 1 && ` ${t('It becomes version {version} there.', { version })}`}
      </p>
      <IdeaCardFields value={text} onChange={setText} nameFixed={card?.nameFixed ?? false} />
      {purpose.asked && entry.project && <PurposeFields purpose={purpose} project={entry.project} />}
      {refused && <RefusedFiles refused={refused} working={working} onPin={onPin} />}
      <EveryoneConsent project={entry.project} agreed={agreed} setAgreed={setAgreed} />
      {raised && (
        <div className="panel-notice" role="status" data-testid="gallery-newer">
          <AlertIcon size={14} />
          <p>
            {t('The gallery has version {version} of “{name}” already. Yours takes its place as version {next}, without what was changed there. Propose it again if you want that.', { version: raised.version - 1, name: raised.name, next: raised.version })}
            {!card?.nameFixed && ` ${t('Or give it another name.')}`}
          </p>
        </div>
      )}
      <button type="button" className="button button-primary copy-commit" disabled={!cardReady(text) || !purpose.ready || !agreed || sending} onClick={() => void send()}>
        {sending && <SpinnerIcon size={13} />}
        {t('Propose it for everyone')}
      </button>
      <Failed>{error}</Failed>
    </div>
  );
}

function RefusedFiles({ refused: { problems, files }, working, onPin }: { refused: Refused; working: boolean; onPin: () => void }) {
  return (
    <div className="offer-problems" data-testid="contribute-problems">
      <p className="copy-subhead">{t('The gallery would not take it as it is')}</p>
      <ProblemList problems={problems} />
      <p className="share-hint">{t('Change the card’s texts, or have the builder change the copy and offer it again; then try once more.')}</p>
      {problems.some(isPinFault) && (
        <>
          <p className="share-hint" data-testid="pin-hint">
            {t('A tile shared with everyone loads scripts from elsewhere only at an exact version and with their hash, so that what was checked is what runs. Your builder can add both.')}
          </p>
          <ChangeTheCopy working={working} onAsk={onPin} />
        </>
      )}
      {files
        .filter((file) => problems.some((problem) => problem.file === file.path))
        .map((file) => (
          <OfferFile key={file.path} file={file} problems={problems} />
        ))}
    </div>
  );
}
