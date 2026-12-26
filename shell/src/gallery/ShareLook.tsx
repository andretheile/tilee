// "Share this look…", from the person's own looks in the settings and from its card in the gallery: the look in light and
// in dark, and two stages in their order. First the people of this server, with the words that its card says of it; then
// everyone, through the gallery, on a server that can propose there. Each has a yes of its own.

import { useId, useState } from 'react';
import { useAction } from '../action.ts';
import { SpinnerIcon } from '../components/icons.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { useAccount } from '../entry/index.ts';
import { errorSentence } from '../error-sentence.ts';
import { relativeTime, useNow } from '../hooks.ts';
import { formatNumber, t } from '../i18n/index.ts';
import { LookSamples, ownLookTitle } from '../look/index.ts';
import { Head, useModal } from '../parts/Dialog.tsx';
import { HubError } from '../request.ts';
import type { GalleryLook, LibraryProblem, OwnLook, SharedLook } from '../server/index.ts';
import { ConsentChoice, consentHint, NewerConsent } from './Consents.tsx';
import { LOOK_CONSENTS } from './consents.ts';
import { ForEveryone } from './EveryoneStage.tsx';
import { wordsOf, wordsReady, wordsText, type WordsText } from './idea-card.ts';
import { CREDIT_MAX, WordsFields } from './IdeaCardFields.tsx';
import { lookError, proposeLook, shareLook, useLooks, withdrawLook, withdrawLookProposal } from './looks.ts';
import { ProblemList } from './ProblemList.tsx';
import { Offered } from './ServerStage.tsx';
import { Failed, Stage } from './Stage.tsx';
import { useSurroundings } from './surroundings.ts';

/** The most characters of a look's title (crates/rules/src/theme/own.rs). */
const TITLE_MAX = 60;

export function ShareLook({ look, onClose }: { look: OwnLook; onClose: () => void }) {
  const { theme } = useSurroundings();
  const id = useId();
  const modal = useModal(onClose);
  return (
    <dialog {...modal} className="dialog look-share" aria-labelledby={id} data-testid="share-look" data-look={look.name}>
      <div className="dialog-body">
        <Head id={id} title={t('Share “{title}”', { title: ownLookTitle(look) })} lead={t('Others take a copy of the look. Your board, your tiles and your background picture are not in it.')} onClose={onClose} />
        <LookSamples look={look} theme={theme} />
        {look.from && !look.from.changed ? <p className="share-hint">{t('This look is still as you took it. Once you have changed its colours, its corners or its font, you can share yours.')}</p> : <Stages look={look} />}
      </div>
    </dialog>
  );
}

function Stages({ look }: { look: OwnLook }) {
  const { board } = useSurroundings();
  const looks = useLooks();
  if (!looks.value) return looks.error ? <Failed>{errorSentence(looks.error)}</Failed> : <LoadingRows />;
  const entry = looks.value.find(({ mine }) => mine?.name === look.name) ?? null;
  const offered = entry?.mine && entry.mine.isCurrent && !entry.mine.isRemoved ? entry : null;
  return (
    <ol className="copy-stages">
      <Here look={look} entry={entry} mine={entry?.mine ?? null} onChanged={looks.again} />
      {board.galleryProposals && (
        <ForEveryone n={2} offered={offered} proposal={entry?.mine?.proposed?.proposal ?? null} takeBack={withdrawLookProposal}>
          {offered && <ProposeForm key={offered.version} entry={offered} />}
        </ForEveryone>
      )}
    </ol>
  );
}

/** What the person says yes to: the page's text of it, or a newer one that the server has. */
function useConsent({ version, text }: { version: string; text: () => string }) {
  const [newer, setNewer] = useState<{ version: string; text: string } | null>(null);
  const [agreed, setAgreed] = useState(false);
  return {
    version: newer?.version ?? version,
    text: newer?.text ?? text(),
    isNewer: newer !== null,
    agreed,
    setAgreed,
    /** Shows the server's text if that is why it refused. */
    refused(failure: unknown): boolean {
      const now = failure instanceof HubError && failure.code === 'consent_outdated' ? (failure.details.consent as { version: string; text: string } | undefined) : undefined;
      if (!now) return false;
      setNewer(now);
      setAgreed(false);
      return true;
    },
  };
}

function Consent({ which, consent }: { which: 'server' | 'everyone'; consent: ReturnType<typeof useConsent> }) {
  const { version, text, isNewer, agreed, setAgreed } = consent;
  return (
    <>
      {isNewer && <NewerConsent />}
      <ConsentChoice which={which} agreed={agreed} setAgreed={setAgreed} hint={consentHint(which, version)}>
        {text}
      </ConsentChoice>
    </>
  );
}

/** What is wrong with what was written for the look, when the server says that. */
function problemsOf(failure: unknown): readonly LibraryProblem[] {
  const { problems } = failure instanceof HubError ? failure.details : { problems: null };
  return Array.isArray(problems) ? (problems as LibraryProblem[]) : [];
}

interface HereProps {
  look: OwnLook;
  /** What is shared of it here. */
  entry: GalleryLook | null;
  mine: SharedLook | null;
  onChanged: () => void;
}

/** Sharing it with the people of this server, or what they have of it. */
function Here({ look, entry, mine, onChanged }: HereProps) {
  const now = useNow();
  const withdrawing = useAction(lookError);
  /** The words are changed, though the look is shared as it is. */
  const [writing, setWriting] = useState(false);
  const title = t('In this server’s gallery');
  const form = (label: string) => (
    <ShareForm
      look={look}
      mine={mine}
      label={label}
      onShared={() => {
        setWriting(false);
        onChanged();
      }}
    />
  );
  if (!entry || !mine) {
    return (
      <Stage n={1} stage="server" state="open" title={title}>
        <p className="share-hint">{t('For the people with an account here.')}</p>
        {form(t('Share it here'))}
      </Stage>
    );
  }
  if (mine.isRemoved) {
    return (
      <Stage n={1} stage="server" state="open" title={title}>
        <p>{t('An administrator took this look out of the gallery, so it gets no new version. Withdraw it first; what you share next is then a new one.')}</p>
        <button type="button" className="button button-small" disabled={withdrawing.busy !== null} onClick={() => void withdrawing.run(() => withdrawLook(entry.id)).then((done) => done && onChanged())}>
          {withdrawing.busy && <SpinnerIcon size={12} />} {t('Withdraw it')}
        </button>
        <Failed>{withdrawing.error}</Failed>
      </Stage>
    );
  }
  const version = formatNumber(entry.version);
  if (!mine.isCurrent) {
    return (
      <Stage n={1} stage="server" state="open" title={title}>
        <p>{t('You changed the look since. People here take version {version}, as it was.', { version })}</p>
        {form(t('Share the new version'))}
      </Stage>
    );
  }
  return (
    <Stage n={1} stage="server" state="done" title={title} at={relativeTime(mine.sharedAt, now)}>
      <p className="share-hint">{t('Version {version}. People here can take it.', { version })}</p>
      <Offered card={`.look-card[data-look="${CSS.escape(entry.id)}"]`} withdraw={() => withdrawLook(entry.id)} onWithdrawn={onChanged}>
        <button type="button" className="link-button" aria-expanded={writing} onClick={() => setWriting(!writing)}>
          {t('Change its words')}
        </button>
      </Offered>
      {writing && form(t('Share the new words'))}
    </Stage>
  );
}

/** What the first card of a look says: what it is called on the person's board. */
const firstWords = ({ title, titles }: OwnLook): WordsText => ({ enTitle: titles?.en ?? title, enDescription: '', deTitle: titles?.de ?? '', deDescription: '' });

function ShareForm({ look, mine, label, onShared }: { look: OwnLook; mine: SharedLook | null; label: string; onShared: () => void }) {
  const [text, setText] = useState(() => (mine ? wordsText(mine) : firstWords(look)));
  const consent = useConsent(LOOK_CONSENTS.server);
  const [problems, setProblems] = useState<readonly LibraryProblem[]>([]);
  const { busy, error, run } = useAction(lookError);
  const write = (change: Partial<WordsText>) => {
    setText({ ...text, ...change });
    // What was wrong is of the words before.
    setProblems([]);
  };
  const share = async () => {
    setProblems([]);
    try {
      await shareLook({ look: look.name, consent: consent.version, ...wordsOf(text) });
    } catch (failure) {
      const wrong = problemsOf(failure);
      setProblems(wrong);
      if (wrong.length === 0 && !consent.refused(failure)) throw failure;
      return;
    }
    onShared();
  };
  return (
    <div className="copy-everyone">
      <div className="copy-fields">
        <WordsFields value={text} onChange={write} titleMax={TITLE_MAX} />
      </div>
      <small className="field-hint">{t('Write the title and the description in English. People whose page is in German see the German ones, if there are any.')}</small>
      {problems.length > 0 && <ProblemList problems={problems} noFile />}
      <Consent which="server" consent={consent} />
      <button type="button" className="button button-primary copy-commit" disabled={!wordsReady(text) || !consent.agreed || busy !== null} onClick={() => void run(share)}>
        {busy && <SpinnerIcon size={13} />}
        {label}
      </button>
      <Failed>{error}</Failed>
    </div>
  );
}

/** Proposing it for everyone as it is shared here, with a name to be credited by. */
function ProposeForm({ entry }: { entry: GalleryLook }) {
  const myName = useAccount()?.user.name ?? '';
  const before = entry.mine?.proposed?.proposalCard;
  const [credit, setCredit] = useState(before ? (before.credit ?? '') : myName);
  const consent = useConsent(LOOK_CONSENTS.everyone);
  const [problems, setProblems] = useState<readonly LibraryProblem[]>([]);
  const { busy, error, run } = useAction(lookError);
  // Once it went, the gallery's news bring the proposal into the stage.
  const propose = async () => {
    setProblems([]);
    try {
      await proposeLook(entry.id, { consent: consent.version, version: entry.version, credit: credit.trim() });
    } catch (failure) {
      const wrong = problemsOf(failure);
      setProblems(wrong);
      if (wrong.length === 0 && !consent.refused(failure)) throw failure;
    }
  };
  return (
    <div className="copy-everyone">
      <p className="share-hint">{t('The look goes as it is in this server’s gallery, with its words there. This server’s administrator looks at it first.')}</p>
      <label className="field">
        <span className="field-label">{t('Credit me as (optional)')}</span>
        <input className="input" value={credit} maxLength={CREDIT_MAX} placeholder={t('Your name, or leave it empty')} onChange={(event) => setCredit(event.target.value)} />
        <small className="field-hint">{t('Exactly as you type it, or no name at all.')}</small>
      </label>
      {problems.length > 0 && <ProblemList problems={problems} noFile />}
      <Consent which="everyone" consent={consent} />
      <button type="button" className="button button-primary copy-commit" disabled={!consent.agreed || busy !== null} onClick={() => void run(propose)}>
        {busy && <SpinnerIcon size={13} />}
        {t('Propose it for everyone')}
      </button>
      <Failed>{error}</Failed>
    </div>
  );
}
