// "Copies for others", the second part of a tile's Share dialog: others take a copy of their own, with
// made-up data in place of the person's. Three stages as one short path, each in its order:
//
// 1. A copy with made-up data. The builder makes it in `offers/<widget>/`: the button asks it by
//    itself (a message of the person's in the builder's chat, which starts a run on their agent), and
//    the dialog may be closed meanwhile; the notices say when the copy is ready. The copy is shown here
//    as it would be offered: live with its example, its facts, every file folded, what the hub refuses
//    in it with its file and line.
// 2. In this server's gallery: the consent with its full text, whose version goes with the offer, and
//    the hash of what was shown (a copy that changed meanwhile is shown again).
// 3. In the gallery for everyone, on a server with an account at the gallery's host only: the card,
//    filled from the entry, the tile and the person's name, the proposal's own consent, and one button
//    that makes the idea's folder and proposes exactly it. The files were shown in stage 2.
//
// A stage that is done says so in one line; the next one is open. The two consents stay two ticks,
// each for its own step; the administrator's Send and Merge stay the administrator's.

import { useEffect, useId, useRef, useState } from 'react';
import {
  GALLERY_PROJECT_PURPOSE_MAX,
  GALLERY_PROPOSAL_CONSENT_VERSION,
  LIBRARY_CONSENT_VERSION,
  type ContributionProject,
  type ContributionStanding,
  type LibraryEntryFull,
  type LibraryFile,
  type LibraryProblem,
  type OwnEntryState,
  type PreparedOffer,
  type ProposalView,
  type ThemeTokens,
} from '@tilee/hub/shared';
import { errorSentence, HubError, type BoardClient, type ClientState } from '../client.ts';
import { consentText, fixRequest, galleryProjectConsentText, galleryProposalConsentText, isPinFault, linesOf, pinRequest, prepareRequest, proposalOpen, proposalStateText } from '../gallery.ts';
import { navigate, relativeTime, useNow } from '../hooks.ts';
import { language, t, useLanguage } from '../i18n/index.ts';
import { saidText } from '../i18n/said.ts';
import { showWhenThere } from '../show-place.ts';
import { sizeText } from '../attachments.ts';
import { AlertIcon, CheckIcon, KeyIcon, PlugIcon, SpinnerIcon, WrenchIcon } from './icons.tsx';
import { PreviewFrame } from './Preview.tsx';
import { Hosts, MainPackage, PackagesList } from './ProjectParts.tsx';
import { ShownText } from './Take.tsx';
import { joinAnd } from './Tile.tsx';

type Copy =
  | { kind: 'loading' }
  | { kind: 'none'; entry: OwnEntryState | null }
  | { kind: 'error'; message: string }
  | { kind: 'prepared'; offer: PreparedOffer };

type StageState = 'done' | 'open' | 'waits' | 'later';

interface Props {
  /** The widget's name, the folder of its copy. */
  name: string;
  /** Its title on the board, until the copy's own is known. */
  title: string;
  client: BoardClient;
  state: ClientState;
  tokens: ThemeTokens;
  /** The hub proposes to the gallery for everyone through its account there: stage 3 is shown. */
  proposals: boolean;
}

export function problemPlace(problem: Pick<LibraryProblem, 'file' | 'line'>): string {
  return problem.line === null ? problem.file : `${problem.file}:${problem.line}`;
}

export function ShareCopies({ name, title, client, state, tokens, proposals }: Props) {
  const lang = useLanguage();
  const now = useNow();
  const [copy, setCopy] = useState<Copy>({ kind: 'loading' });
  const [reloads, setReloads] = useState(0);
  const reload = () => setReloads((n) => n + 1);
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const ask = state.copyAsks[name];
  const working = asking || (ask !== undefined && !ask.ended);
  const offersStamp = state.offersStamp?.widget === name ? state.offersStamp.n : 0;
  const shownHash = useRef<string | null>(null);
  /** The copy changed after it was shown: it is shown again, and the consent unticked. */
  const [changed, setChanged] = useState(0);

  // The copy, again whenever the runner uploads a new one (the `offers` event), a request ended, or an offer was made.
  useEffect(() => {
    let current = true;
    client.preparedOffer(name, lang).then(
      (offer) => {
        if (!current) return;
        setCopy({ kind: 'prepared', offer });
        if (shownHash.current !== null && shownHash.current !== offer.shown) setChanged((n) => n + 1);
        shownHash.current = offer.shown;
      },
      (failure: unknown) => {
        if (!current) return;
        if (failure instanceof HubError && failure.code === 'not_prepared') setCopy({ kind: 'none', entry: (failure.details.entry as OwnEntryState | null | undefined) ?? null });
        else setCopy({ kind: 'error', message: judgedErrorText(failure) });
      },
    );
    return () => {
      current = false;
    };
  }, [client, name, lang, offersStamp, reloads, ask?.ended]);

  const request = async (text: string) => {
    setAsking(true);
    setAskError(null);
    try {
      await client.askBuilderFor(name, text);
    } catch (failure) {
      setAskError(errorSentence(failure));
    } finally {
      setAsking(false);
    }
  };

  const prepared = copy.kind === 'prepared' ? copy.offer : null;
  const entry = copy.kind === 'prepared' ? copy.offer.entry : copy.kind === 'none' ? copy.entry : null;
  /** In this server's gallery, as the copy is now (or, with no copy, as it was offered). */
  const offered = entry !== null && !entry.removed && (prepared === null || entry.same);
  const copyState: StageState = prepared ? 'done' : working ? 'waits' : 'open';
  const serverState: StageState = offered ? 'done' : prepared ? 'open' : 'later';

  return (
    <section className="share-section share-copies" aria-labelledby="share-copies" data-testid="share-copies">
      <h3 id="share-copies" className="share-heading" tabIndex={-1}>
        {t('Copies for others')}
      </h3>
      <p className="share-hint">{t('Others take a copy of their own, with made-up data in place of yours. Nobody sees a copy before you say yes.')}</p>
      {copy.kind === 'loading' && <p className="share-hint">{t('Loading…')}</p>}
      {copy.kind === 'error' && (
        <div className="panel-notice" data-tone="danger" role="alert">
          <AlertIcon size={14} />
          <p>{copy.message}</p>
          <button type="button" className="button button-small" onClick={() => (setCopy({ kind: 'loading' }), reload())}>
            {t('Try again')}
          </button>
        </div>
      )}
      {(copy.kind === 'none' || copy.kind === 'prepared') && (
        <ol className="copy-stages">
          <Stage n={1} stage="copy" state={copyState} title={t('A copy with made-up data')} at={prepared ? relativeTime(prepared.preparedAt, now) : null}>
            {prepared === null ? (
              working ? (
                <p className="copy-working" role="status">
                  <SpinnerIcon size={12} /> {t('The builder is making the copy. You can close this: you hear it in your notices when the copy is ready.')}
                </p>
              ) : (
                <>
                  <p>{t('The builder makes it from your tile, without your data, names or secrets. You look at it here before anyone else sees it.')}</p>
                  {ask?.ended && <p className="share-hint">{t('The builder ended without a copy. Its answer is in the chat.')}</p>}
                  <button type="button" className="button button-primary" disabled={asking} onClick={() => void request(prepareRequest(name))}>
                    <WrenchIcon size={13} />
                    {t('Ask the builder to make it')}
                  </button>
                  <p className="share-hint">{t('This sends the builder a message of yours, which runs on your agent as any message does. You can close this meanwhile.')}</p>
                </>
              )
            ) : serverState === 'open' ? (
              <CopyView offer={prepared} title={title} tokens={tokens} changed={changed > 0} working={working} onFix={() => void request(fixRequest(name))} />
            ) : null}
            {askError && (
              <p className="form-error" role="alert">
                {askError}
              </p>
            )}
          </Stage>
          <ServerStage
            name={name}
            client={client}
            state={serverState}
            prepared={prepared}
            entry={entry}
            changed={changed}
            now={now}
            onDone={reload}
            onChanged={(next) => {
              shownHash.current = next.shown;
              setCopy({ kind: 'prepared', offer: next });
              setChanged((n) => n + 1);
            }}
          />
          {proposals && (
            <EveryoneStage
              client={client}
              state={state}
              entry={offered ? entry : null}
              working={working}
              onPin={() => void request(pinRequest(name))}
            />
          )}
        </ol>
      )}
    </section>
  );
}

/** One stage of the path: its number, or a tick once done; its name, and what it holds while it is open. */
function Stage({ n, stage, state, title, at, children }: { n: number; stage: string; state: StageState; title: string; at?: string | null; children?: React.ReactNode }) {
  return (
    <li className="copy-stage" data-stage={stage} data-state={state} aria-current={state === 'open' || state === 'waits' ? 'step' : undefined}>
      <span className="copy-stage-mark" aria-hidden="true">
        {state === 'done' ? <CheckIcon size={12} /> : n}
      </span>
      <div className="copy-stage-body">
        <p className="copy-stage-title">
          <span>{title}</span>
          {state === 'done' && <span className="sr-only"> {t('(done)')}</span>}
          {at && <span className="copy-stage-time">{at}</span>}
        </p>
        {children}
      </div>
    </li>
  );
}

/** The copy as it would be offered: live with its example, its facts and what goes with it, its files folded, and what has to change first. */
function CopyView({ offer, title, tokens, changed, working, onFix }: { offer: PreparedOffer; title: string; tokens: ThemeTokens; changed: boolean; working: boolean; onFix: () => void }) {
  /** Where the preview puts "Try it": below it, but before the frame in the page. */
  const [trySlot, setTrySlot] = useState<HTMLElement | null>(null);
  const problems = offer.problems;
  const warnings = offer.warnings ?? [];
  return (
    <div className="copy-view">
      {changed && (
        <p className="panel-notice" data-tone="muted" role="status">
          <AlertIcon size={14} />
          <span>{t('The copy changed since it was shown. This is the copy as it is now: look at it again before you offer it.')}</span>
        </p>
      )}
      <div className="copy-card">
        <div className="tile offer-preview">
          <PreviewFrame key={offer.shown} url={offer.preview} name={offer.widget} example={offer.example} title={offer.title || title} tokens={tokens} tryIn={trySlot} />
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
      {offer.project && (
        <div className="offer-project" data-testid="offer-project">
          <p className="field-hint">
            {t('It goes with your project {name}, as your workspace has it now: whoever takes the tile is shown this, and on their yes it is set up in their workspace.', { name: offer.project.name })}
          </p>
          <MainPackage p={offer.project} />
          <p className="field-hint">{t('Packages from PyPI, each checked against its hash: {n} in all', { n: String(offer.project.packages.length) })}</p>
          <PackagesList packages={offer.project.packages} />
          <Hosts hosts={offer.project.hosts} />
          {offer.project.purpose && <p className="field-hint">{t('What it is for, as others will read it: {purpose}', { purpose: offer.project.purpose })}</p>}
        </div>
      )}
      {problems.length > 0 && (
        <div className="offer-problems" data-testid="copy-problems">
          <p className="copy-subhead">{t('What has to change first')}</p>
          <ProblemList problems={problems} />
          <p className="share-hint">{t('Nobody can wave these through: the builder changes the copy, and you look at it again.')}</p>
          {working ? (
            <p className="copy-working" role="status">
              <SpinnerIcon size={12} /> {t('The builder is changing the copy.')}
            </p>
          ) : (
            <button type="button" className="button" onClick={onFix}>
              <WrenchIcon size={13} />
              {t('Ask the builder to change the copy')}
            </button>
          )}
        </div>
      )}
      {warnings.length > 0 && (
        <div className="offer-warnings">
          <p className="copy-subhead">{t('Worth a look')}</p>
          <ProblemList problems={warnings} />
          <p className="share-hint">{t('These stop nothing: you can offer it as it is.')}</p>
        </div>
      )}
      <details className="copy-files" data-testid="copy-files">
        <summary>{t('Every file of the copy')}</summary>
        {offer.files.map((file) => (
          <OfferFile key={file.path} path={file.path} content={file.content} problems={problems.filter((p) => p.file === file.path)} />
        ))}
      </details>
    </div>
  );
}

function ProblemList({ problems }: { problems: readonly (Pick<LibraryProblem, 'file' | 'line' | 'message' | 'messageSaid'> & { reason: string })[] }) {
  return (
    <ul className="offer-problem-list">
      {problems.map((problem, index) => (
        <li key={`${problem.file}:${problem.line ?? ''}:${index}`} data-reason={problem.reason}>
          <code>{problemPlace(problem)}</code>
          {/* The hub's sentence in the page's language. */}
          <span>{saidText(problem.message, problem.messageSaid)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Stage 2: offering the copy to this server's gallery, or what is there of it. */
function ServerStage({
  name,
  client,
  state,
  prepared,
  entry,
  changed,
  now,
  onDone,
  onChanged,
}: {
  name: string;
  client: BoardClient;
  state: StageState;
  prepared: PreparedOffer | null;
  entry: OwnEntryState | null;
  /** Counts the times the copy changed while it was shown: the consent is unticked each time. */
  changed: number;
  now: number;
  onDone: () => void;
  onChanged: (next: PreparedOffer) => void;
}) {
  const consentId = useId();
  const [agreed, setAgreed] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The consent the hub asks for when its text changed after this page was made (409 consent_outdated). */
  const [consent, setConsent] = useState<{ version: string; text: string } | null>(null);
  const [withdrawing, setWithdrawing] = useState<'asking' | 'busy' | null>(null);
  const problems = prepared?.problems ?? [];
  useEffect(() => setAgreed(false), [changed]);

  const offer = async (copy: PreparedOffer) => {
    setSending(true);
    setError(null);
    try {
      await client.offerWidget(name, copy.shown, consent?.version ?? LIBRARY_CONSENT_VERSION);
      setAgreed(false);
      onDone();
    } catch (failure) {
      const details = failure instanceof HubError ? failure.details : {};
      const code = failure instanceof HubError ? failure.code : '';
      if (code === 'changed' && details.prepared) {
        // The copy is another one by now; this is it.
        onChanged(details.prepared as PreparedOffer);
      } else if (code === 'not_offerable' && Array.isArray(details.problems)) {
        onChanged({ ...copy, problems: details.problems as LibraryProblem[] });
      } else if (code === 'consent_outdated' && details.consent && typeof details.consent === 'object') {
        const asked = details.consent as { version?: unknown; text?: unknown };
        if (typeof asked.version === 'string' && typeof asked.text === 'string') setConsent({ version: asked.version, text: asked.text });
        setAgreed(false);
      } else if (code === 'not_prepared' || code === 'entry_removed') {
        onDone();
      } else {
        setError(offerErrorText(failure));
      }
    } finally {
      setSending(false);
    }
  };

  const withdraw = async (id: string) => {
    setWithdrawing('busy');
    setError(null);
    try {
      await client.withdrawEntry(id);
      setWithdrawing(null);
      onDone();
    } catch (failure) {
      setError(errorSentence(failure));
      setWithdrawing('asking');
    }
  };

  const title = t('In this server’s gallery');
  if (state === 'later') {
    return (
      <Stage n={2} stage="server" state="later" title={title}>
        <p className="share-hint">{t('For the people with an account here.')}</p>
      </Stage>
    );
  }
  if (state === 'done' && entry) {
    return (
      <Stage n={2} stage="server" state="done" title={title} at={relativeTime(entry.offeredAt, now)}>
        <p className="share-hint">{t('Version {version}. People here can take it.', { version: entry.version })}</p>
        {withdrawing ? (
          <div className="secret-confirm" role="group" aria-label={t('Withdraw it?')}>
            <p>{t('Withdraw it from this server’s gallery? Copies others took stay with them.')}</p>
            <button type="button" className="button button-small button-danger" disabled={withdrawing === 'busy'} autoFocus onClick={() => void withdraw(entry.id)}>
              {withdrawing === 'busy' && <SpinnerIcon size={12} />} {t('Withdraw')}
            </button>
            <button type="button" className="button button-small" disabled={withdrawing === 'busy'} onClick={() => setWithdrawing(null)}>
              {t('Keep it')}
            </button>
          </div>
        ) : (
          <p className="copy-links">
            <button
              type="button"
              className="link-button"
              onClick={(event) => {
                event.currentTarget.closest('dialog')?.close();
                navigate('/gallery');
                showWhenThere(`.gallery-card[data-entry="${CSS.escape(entry.id)}"]`);
              }}
            >
              {t('Show its card')}
            </button>
            <button type="button" className="link-button" onClick={() => setWithdrawing('asking')}>
              {t('Withdraw')}
            </button>
          </p>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </Stage>
    );
  }
  const removed = entry?.removed === true;
  return (
    <Stage n={2} stage="server" state="open" title={title}>
      {entry && !removed && (
        <p className="share-hint" role="note">
          {t('You offered this tile before. This copy becomes version {version} of it; copies others took keep the version they have.', { version: entry.version + 1 })}
        </p>
      )}
      {removed && entry && (
        <div className="panel-notice" data-tone="danger" role="alert">
          <AlertIcon size={14} />
          <p>{t('An administrator removed your entry of this tile from the gallery, so it gets no new version. Withdraw it first; your next offer is then a new entry.')}</p>
          <button type="button" className="button button-small" disabled={withdrawing === 'busy'} onClick={() => void withdraw(entry.id)}>
            {withdrawing === 'busy' && <SpinnerIcon size={12} />} {t('Withdraw it')}
          </button>
        </div>
      )}
      {consent && <p className="dialog-notice">{t('The text of the consent changed on the server. Read it again before you offer:')}</p>}
      <label className="offer-consent-choice" data-testid="server-consent">
        <input type="checkbox" checked={agreed} disabled={problems.length > 0 || removed} aria-describedby={consentId} onChange={(event) => setAgreed(event.target.checked)} />
        <span>{consent ? consent.text : consentText()}</span>
      </label>
      <p id={consentId} className="share-hint">
        {problems.length > 0
          ? t('It can be offered once nothing has to change any more.')
          : t('Consent text, version {version}. It is kept with your offer.', { version: consent?.version ?? LIBRARY_CONSENT_VERSION })}
      </p>
      <button
        type="button"
        className="button button-primary copy-commit"
        disabled={!prepared || !agreed || sending || problems.length > 0 || removed}
        onClick={() => prepared && void offer(prepared)}
      >
        {sending && <SpinnerIcon size={13} />}
        {t('Offer it here')}
      </button>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </Stage>
  );
}

/** Why an offer was refused, where the dialog does not show the copy again. */
function offerErrorText(failure: unknown): string {
  if (failure instanceof HubError && failure.code === 'too_many_entries') return t('You have 50 entries in the gallery, the most an account may have. Withdraw one first.');
  if (failure instanceof HubError && failure.code === 'too_many_offers') return t('You made 10 offers in the last hour, the most there may be. Try again later.');
  return judgedErrorText(failure);
}

/** The hub judges copies of an account at most 20 times a minute; any other refusal in its words. */
function judgedErrorText(failure: unknown): string {
  if (failure instanceof HubError && failure.status === 429 && failure.code !== 'too_many_offers') {
    return t('Your copies were checked many times in the last minute. Wait a moment, then try again.');
  }
  return errorSentence(failure);
}

// --- stage 3: the gallery for everyone ----------------------------------------------------------------

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const TITLE_MAX = 80;
const DESCRIPTION_MAX = 500;
const CREDIT_MAX = 60;

/** Why it could not be proposed, in the page's words. */
function proposalError(error: unknown): string {
  if (error instanceof HubError) {
    if (error.code === 'invalid_credit') return t('A name to be credited by is a name as you write it, at most 60 characters: no handle, no mail address, no address of a site.');
    if (error.code === 'rate_limited') return t('That was many tries in a short time. Wait a while, then try again.');
    if (error.code === 'entry_removed') return t('An administrator removed this entry from the gallery here, so it cannot be shared with everyone.');
    if (error.code === 'changed') return t('You offered a new version of this tile meanwhile. Close this and open it again to share the version that is offered now.');
    if (error.code === 'proposal_open') return t('This tile has a proposal that has not ended yet. Take it back, or wait until it ends.');
    if (error.code === 'too_many_proposals') return t('Five of your proposals wait for the administrator already. Take one back, or wait until they are answered.');
    if (error.code === 'proposals_full') return t('Many proposals wait on this server already. Try again later.');
    if (error.code === 'consent_outdated') return t('The consent text has changed. Close this and open it again to read the current one.');
  }
  return errorSentence(error);
}

/**
 * Stage 3: the entry in this server's gallery proposed for the gallery for everyone, or where its
 * proposal stands. `entry` is null until stage 2 is done.
 */
function EveryoneStage({ client, state, entry, working, onPin }: { client: BoardClient; state: ClientState; entry: OwnEntryState | null; working: boolean; onPin: () => void }) {
  const [full, setFull] = useState<LibraryEntryFull | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title = t('In the gallery for everyone');
  const id = entry?.id ?? null;
  const version = entry?.version ?? 0;

  // The entry with its latest proposal, again with every `library` event (a proposal's state changes with one).
  useEffect(() => {
    if (id === null) return;
    let current = true;
    client.libraryEntry(id, language()).then(
      (loaded) => current && setFull(loaded),
      (failure: unknown) => current && setError(errorSentence(failure)),
    );
    return () => {
      current = false;
    };
  }, [client, id, version, state.libraryStamp]);

  if (!entry) {
    return (
      <Stage n={3} stage="everyone" state="later" title={title}>
        <p className="share-hint">{t('Public, under an open licence. Possible once it is in this server’s gallery.')}</p>
      </Stage>
    );
  }
  const shown = full !== null && full.id === entry.id && full.version === entry.version ? full : null;
  if (!shown) {
    return (
      <Stage n={3} stage="everyone" state="open" title={title}>
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : (
          <p className="share-hint">{t('Loading…')}</p>
        )}
      </Stage>
    );
  }
  const proposal = shown.proposal ?? null;
  const takeBack = async () => {
    setBusy(true);
    setError(null);
    try {
      await client.withdrawProposal(shown.id);
    } catch (failure) {
      setError(failure instanceof HubError && failure.code === 'not_waiting' ? t('It is being sent or was sent already, so it can no longer be taken back here.') : errorSentence(failure));
    } finally {
      setBusy(false);
    }
  };
  if (proposal && proposalOpen(proposal)) {
    return (
      <Stage n={3} stage="everyone" state="waits" title={title}>
        <ProposalLine proposal={proposal} />
        {proposal.state === 'waiting' && (
          <button type="button" className="button button-small" disabled={busy} onClick={() => void takeBack()}>
            {busy && <SpinnerIcon size={12} />} {t('Take it back')}
          </button>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </Stage>
    );
  }
  if (proposal?.state === 'merged') {
    return (
      <Stage n={3} stage="everyone" state="done" title={title}>
        <ProposalLine proposal={proposal} />
      </Stage>
    );
  }
  return (
    <Stage n={3} stage="everyone" state="open" title={title}>
      {proposal && <ProposalLine proposal={proposal} />}
      <EveryoneForm key={`${shown.id}@${shown.version}`} client={client} state={state} entry={shown} last={proposal} working={working} onPin={onPin} />
    </Stage>
  );
}

/** Where the proposal stands, with the administrator's sentence or the check's faults, and its link at the gallery. */
function ProposalLine({ proposal }: { proposal: ProposalView }) {
  return (
    <div className="copy-proposal" data-testid="proposal" data-state={proposal.state} data-proposal={proposal.id}>
      <p role="status">{proposalStateText(proposal.state)}</p>
      {proposal.state === 'declined' && proposal.reason && <p className="gallery-proposal-reason">{t('The administrator wrote: “{reason}”', { reason: proposal.reason })}</p>}
      {proposal.state === 'refused' && proposal.problems.length > 0 && <ProblemList problems={proposal.problems.slice(0, 5)} />}
      {proposal.link && (
        <a className="gallery-proposal-link" href={proposal.link} target="_blank" rel="noopener noreferrer">
          {t('Open the proposal at the gallery')}
        </a>
      )}
    </div>
  );
}

/**
 * The card of the idea, filled in: the name of the last proposal, else the entry's; the title and
 * text of the tile; the person's name to be credited by. The version follows the last proposal: the
 * next one after an idea the gallery took, else the same. The project's purpose for a tile whose
 * project goes with it. Then the proposal's consent, and one button that makes the folder and
 * proposes exactly it.
 */
function EveryoneForm({ client, state, entry, last, working, onPin }: { client: BoardClient; state: ClientState; entry: LibraryEntryFull; last: ProposalView | null; working: boolean; onPin: () => void }) {
  const consentId = useId();
  const [name, setName] = useState(last?.name ?? entry.widget);
  const [credit, setCredit] = useState(state.me?.name ?? '');
  const [enTitle, setEnTitle] = useState(entry.title);
  const [enDescription, setEnDescription] = useState(entry.description);
  const [deTitle, setDeTitle] = useState('');
  const [deDescription, setDeDescription] = useState('');
  const version = last ? (last.state === 'merged' ? last.version + 1 : last.version) : 1;
  // The project's purpose, for a tile whose project goes with it.
  const [standing, setStanding] = useState<ContributionStanding['project'] | 'loading' | 'unknown'>(entry.project ? 'loading' : null);
  const [purposeEn, setPurposeEn] = useState(entry.project?.purpose ?? '');
  const [purposeDe, setPurposeDe] = useState('');
  /** The hub asked for the purpose although the page thought only the tile goes (the gallery changed meanwhile). */
  const [purposeAsked, setPurposeAsked] = useState(false);
  const [purposeFault, setPurposeFault] = useState<{ field: 'en' | 'de'; text: string } | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** What the gallery would not take, with the files at fault. */
  const [refused, setRefused] = useState<{ problems: LibraryProblem[]; files: LibraryFile[] } | null>(null);

  useEffect(() => {
    if (!entry.project) return;
    let current = true;
    client.contributionStanding(entry.id).then(
      (answer) => {
        if (!current) return;
        setStanding(answer.project);
        // The gallery's purpose of its project, which this makes a new version of.
        if (answer.project?.gallery) {
          setPurposeEn(answer.project.gallery.en);
          setPurposeDe(answer.project.gallery.de ?? '');
        }
      },
      // Not known: the fields are shown, and the hub uses them only when the project goes along.
      () => current && setStanding('unknown'),
    );
    return () => {
      current = false;
    };
  }, [client, entry.id, entry.project]);

  const purposeShown = entry.project !== undefined && standing !== 'loading' && (purposeAsked || standing === 'unknown' || (standing !== null && standing.kind !== 'there'));
  const german = deTitle.trim() !== '' || deDescription.trim() !== '';
  const ready =
    NAME.test(name) &&
    enTitle.trim() !== '' &&
    enDescription.trim() !== '' &&
    (!german || (deTitle.trim() !== '' && deDescription.trim() !== '')) &&
    standing !== 'loading' &&
    (!purposeShown || purposeEn.trim() !== '') &&
    agreed;

  const typed = () => ({
    consent: GALLERY_PROPOSAL_CONSENT_VERSION,
    name,
    credit: credit.trim() || null,
    version,
    entryVersion: entry.version,
    en: { title: enTitle.trim(), description: enDescription.trim() },
    de: german ? { title: deTitle.trim(), description: deDescription.trim() } : null,
    tags: entry.tags,
    // The yes names the project the consent named.
    ...(entry.project ? { project: entry.project.digest } : {}),
    ...(purposeShown ? { purpose: { en: purposeEn.trim(), de: purposeDe.trim() || null } } : {}),
  });

  /** Makes the idea's folder as the gallery would hold it, and proposes exactly it, by its hash. */
  const propose = async () => {
    setSending(true);
    setError(null);
    setRefused(null);
    setPurposeFault(null);
    try {
      const made = await client.contribute(entry.id, typed());
      if (made.kind === 'propose') await client.propose(entry.id, { ...typed(), hash: made.hash });
      // The library event brings the proposal into the stage.
    } catch (failure) {
      // What the project is for, said at its field.
      if (failure instanceof HubError && (failure.code === 'purpose_required' || failure.code === 'invalid_purpose')) {
        setPurposeAsked(true);
        setPurposeFault(
          failure.code === 'purpose_required'
            ? { field: 'en', text: t('Say in English what the project is for.') }
            : { field: failure.details.field === 'de' ? 'de' : 'en', text: t('At most {n} characters, and none that do not show or that change the direction of text.', { n: GALLERY_PROJECT_PURPOSE_MAX }) },
        );
      } else if (failure instanceof HubError && failure.code === 'not_shareable' && Array.isArray(failure.details.problems)) {
        const project = failure.details.project as ContributionProject | null | undefined;
        const files = Array.isArray(failure.details.files) ? (failure.details.files as LibraryFile[]) : [];
        // The project's folder with the tile's, by its path in the gallery, as its problems name it.
        const projectFiles = project && Array.isArray(project.files) ? project.files.map((f) => ({ path: `projects/${project.name}/${f.path}`, content: f.content })) : [];
        setRefused({ problems: failure.details.problems as LibraryProblem[], files: [...files, ...projectFiles] });
      } else setError(proposalError(failure));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="copy-everyone">
      <p className="share-hint">{t('The copy in this server’s gallery goes, with the card below. This server’s administrator looks at it first.')}</p>
      <div className="copy-fields">
        <label className="field">
          <span className="field-label">{t('Name of the idea')}</span>
          <input className="input" value={name} maxLength={40} spellCheck={false} onChange={(event) => setName(event.target.value)} aria-invalid={!NAME.test(name)} />
          <small className="field-hint">{t('Its folder in the gallery: lowercase letters, digits and hyphens.')}</small>
        </label>
        <label className="field">
          <span className="field-label">{t('Credit me as (optional)')}</span>
          <input className="input" value={credit} maxLength={CREDIT_MAX} placeholder={t('Your name, or leave it empty')} onChange={(event) => setCredit(event.target.value)} />
          <small className="field-hint">{t('Exactly as you type it, or no name at all. Nothing else of you goes with the idea: not your handle, your address or this server’s.')}</small>
        </label>
        <label className="field">
          <span className="field-label">{t('Title')}</span>
          <input className="input" value={enTitle} maxLength={TITLE_MAX} onChange={(event) => setEnTitle(event.target.value)} />
        </label>
        <label className="field">
          <span className="field-label">{t('Title in German (optional)')}</span>
          <input className="input" value={deTitle} maxLength={TITLE_MAX} onChange={(event) => setDeTitle(event.target.value)} />
        </label>
        {/* A text area's name is its label alone, not its text as well. */}
        <label className="field">
          <span className="field-label">{t('Description')}</span>
          <textarea className="input" aria-label={t('Description')} value={enDescription} maxLength={DESCRIPTION_MAX} rows={3} onChange={(event) => setEnDescription(event.target.value)} />
        </label>
        <label className="field">
          <span className="field-label">{t('Description in German (optional)')}</span>
          <textarea className="input" aria-label={t('Description in German (optional)')} value={deDescription} maxLength={DESCRIPTION_MAX} rows={3} onChange={(event) => setDeDescription(event.target.value)} />
        </label>
      </div>
      <small className="field-hint" data-testid="contribute-english-hint">
        {t('The title and description are in English: everyone who looks at the gallery reads this card. They start as your tile’s own, which may be in another language.')}
      </small>
      {purposeShown && entry.project && (
        <div className="copy-fields" data-testid="contribute-purpose">
          <label className="field">
            <span className="field-label">{t('What the project {name} is for, in English', { name: entry.project.name })}</span>
            <textarea className="input" aria-label={t('What the project {name} is for, in English', { name: entry.project.name })} value={purposeEn} maxLength={GALLERY_PROJECT_PURPOSE_MAX} rows={2} aria-invalid={purposeEn.trim() === '' || purposeFault?.field === 'en'} onChange={(event) => setPurposeEn(event.target.value)} />
            <small className="field-hint">{t('In English: everyone who takes this tile reads it before they say yes to the project. Your workspace’s sentence may be in another language.')}</small>
            {purposeFault?.field === 'en' && (
              <small className="form-error" role="alert">
                {purposeFault.text}
              </small>
            )}
          </label>
          <label className="field">
            <span className="field-label">{t('What the project {name} is for, in German (optional)', { name: entry.project.name })}</span>
            <textarea className="input" aria-label={t('What the project {name} is for, in German (optional)', { name: entry.project.name })} value={purposeDe} maxLength={GALLERY_PROJECT_PURPOSE_MAX} rows={2} aria-invalid={purposeFault?.field === 'de'} onChange={(event) => setPurposeDe(event.target.value)} />
            {purposeFault?.field === 'de' && (
              <small className="form-error" role="alert">
                {purposeFault.text}
              </small>
            )}
          </label>
        </div>
      )}
      {refused && (
        <div className="offer-problems" data-testid="contribute-problems">
          <p className="copy-subhead">{t('The gallery would not take it as it is')}</p>
          <ProblemList problems={refused.problems} />
          <p className="share-hint">{t('Change the card’s texts, or have the builder change the copy and offer it again; then try once more.')}</p>
          {refused.problems.some(isPinFault) && (
            <>
              <p className="share-hint" data-testid="pin-hint">
                {t('A tile shared with everyone loads scripts from elsewhere only at an exact version and with their hash, so that what was checked is what runs. Your builder can add both.')}
              </p>
              {working ? (
                <p className="copy-working" role="status">
                  <SpinnerIcon size={12} /> {t('The builder is changing the copy.')}
                </p>
              ) : (
                <button type="button" className="button" onClick={onPin}>
                  <WrenchIcon size={13} />
                  {t('Ask the builder to change the copy')}
                </button>
              )}
            </>
          )}
          {refused.files
            .filter((file) => refused.problems.some((p) => p.file === file.path))
            .map((file) => (
              <OfferFile key={file.path} path={file.path} content={file.content} problems={refused.problems.filter((p) => p.file === file.path)} />
            ))}
        </div>
      )}
      <label className="offer-consent-choice" data-testid="everyone-consent">
        <input type="checkbox" checked={agreed} aria-describedby={consentId} onChange={(event) => setAgreed(event.target.checked)} />
        <span>
          {galleryProposalConsentText()}
          {entry.project && <span data-testid="consent-project"> {galleryProjectConsentText(entry.project)}</span>}
        </span>
      </label>
      <p id={consentId} className="share-hint">
        {t('Consent text, version {version}. It is kept with the proposal.', { version: GALLERY_PROPOSAL_CONSENT_VERSION })}
      </p>
      <button type="button" className="button button-primary copy-commit" disabled={!ready || sending} onClick={() => void propose()}>
        {sending && <SpinnerIcon size={13} />}
        {t('Propose it for everyone')}
      </button>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** One file of a copy, as text with its line numbers; the lines with a problem marked. */
export function OfferFile({ path, content, problems }: { path: string; content: string; problems: LibraryProblem[] }) {
  const [open, setOpen] = useState(problems.length > 0);
  const marked = new Set(problems.map((p) => p.line).filter((line): line is number => line !== null));
  const size = new TextEncoder().encode(content).length;
  return (
    <details className="code-file" open={open} onToggle={(event) => setOpen(event.currentTarget.open)} data-file={path}>
      <summary className="code-file-name">
        <code>{path}</code>
        <span className="code-file-size">{sizeText(size)}</span>
        {problems.length > 0 && (
          <span className="code-file-problems">
            <AlertIcon size={12} /> {t('{n} problem|{n} problems', { n: problems.length })}
          </span>
        )}
      </summary>
      {open && (
        <pre className="code-file-text code-lines" tabIndex={0} aria-label={path}>
          {linesOf(content).map((line, index) => (
            <span key={index} className="code-line" data-line={index + 1} data-problem={marked.has(index + 1) ? '' : undefined}>
              <ShownText text={line} />
              {'\n'}
            </span>
          ))}
        </pre>
      )}
    </details>
  );
}
