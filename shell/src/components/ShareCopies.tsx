// "Copies for others", the second part of a tile's Share dialog, and the same path under a builder's
// answer in the chat (`CopyPath`, one implementation for both places, each showing the copy as it is
// now): others take a copy of their own, with made-up data in place of the person's. Three stages as
// one short path, each in its order:
//
// 1. A copy with made-up data. The builder makes it in `offers/<widget>/`: the button asks it by
//    itself (a message of the person's in the builder's chat, which starts a run on their agent), or
//    the person asks it in their own words there; the dialog may be closed meanwhile, and the answer
//    has this path under it. The copy is shown as it would be offered: live with its example (folded
//    at first in the chat), its facts, every file folded, what the hub refuses in it with its file and line.
// 2. In this server's gallery: the consent with its full text, whose version goes with the offer, and
//    the hash of what was shown (a copy that changed meanwhile is shown again).
// 3. In the gallery for everyone, on a server with an account at the gallery's host only: the card,
//    filled from the entry, the tile and the person's name, the proposal's own consent, and one button
//    that makes the idea's folder and proposes exactly it. The files were shown in stage 2.
//
// A stage that is done says so in one line; the next one is open. The two consents stay two ticks,
// each for its own step; the administrator's Send and Merge stay the administrator's.
//
// A new version of a tile offered before is one step: the new copy told as what changed since the
// version offered last, both consents ticked again, and one button that offers it here and, when the
// idea went to the gallery for everyone before, proposes it there too with last time's card (the
// version rises by itself). When the tile changed after its copy, the dialog says so and the builder
// makes a new copy on one button.

import { useEffect, useId, useRef, useState } from 'react';
import {
  type CopyChanges,
  GALLERY_PROJECT_PURPOSE_MAX,
  GALLERY_PROPOSAL_CONSENT_VERSION,
  LIBRARY_CONSENT_VERSION,
  type ContributionProject,
  type ContributionRequest,
  type ContributionStanding,
  type LibraryEntryFull,
  type LibraryFile,
  type LibraryProblem,
  type OwnEntryState,
  PLAYBOOK_FILE,
  type PreparedOffer,
  type ProposalCard,
  type ProposalView,
  type ThemeTokens,
} from '@tilee/hub/shared';
import { errorSentence, HubError, type BoardClient, type ClientState } from '../client.ts';
import { consentText, fixRequest, galleryProjectConsentText, galleryProposalConsentText, isPinFault, linesOf, pinRequest, prepareRequest, proposalOpen, proposalStateText } from '../gallery.ts';
import { navigate, relativeTime, useNow } from '../hooks.ts';
import { language, t, useLanguage } from '../i18n/index.ts';
import { joinAnd } from '../tile-names.ts';
import { saidText } from '../i18n/said.ts';
import { showWhenThere } from '../show-place.ts';
import { sizeText } from '../attachments.ts';
import { AlertIcon, CheckIcon, KeyIcon, PlugIcon, SpinnerIcon, WrenchIcon } from './icons.tsx';
import { PreviewFrame } from './Preview.tsx';
import { Hosts, MainPackage, PackagesList } from './ProjectParts.tsx';
import { ShownText } from './Take.tsx';
import { scriptLine } from './TileUpdate.tsx';

type Copy =
  | { kind: 'loading' }
  | { kind: 'none'; entry: OwnEntryState | null; tileChangedAt: string | null }
  | { kind: 'error'; message: string }
  | { kind: 'prepared'; offer: PreparedOffer };

type StageState = 'done' | 'open' | 'waits' | 'later';

/** Where the path stands: in the tile's Share dialog, or under a builder's answer in the chat. */
export type CopyPlace = 'dialog' | 'chat';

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

/** Whether a tile changed after its copy was made, or, with no copy, after it was offered: the copy is outdated. */
export function copyOutdated(changedAt: string | null, preparedAt: string | null, offeredAt: string | null): boolean {
  const since = preparedAt ?? offeredAt;
  return changedAt !== null && since !== null && Date.parse(changedAt) > Date.parse(since);
}

export function problemPlace(problem: Pick<LibraryProblem, 'file' | 'line'>): string {
  return problem.line === null ? problem.file : `${problem.file}:${problem.line}`;
}

export function ShareCopies(props: Props) {
  return (
    <section className="share-section share-copies" aria-labelledby="share-copies" data-testid="share-copies">
      <h3 id="share-copies" className="share-heading" tabIndex={-1}>
        {t('Copies for others')}
      </h3>
      <p className="share-hint">{t('Others take a copy of their own, with made-up data in place of yours. Nobody sees a copy before you say yes.')}</p>
      <CopyPath {...props} place="dialog" />
    </section>
  );
}

/** The three stages of a tile's copy for others, or the one step of its new version, as they are now. */
export function CopyPath({ name, title, client, state, tokens, proposals, place }: Props & { place: CopyPlace }) {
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
        if (failure instanceof HubError && failure.code === 'not_prepared') setCopy({
            kind: 'none',
            entry: (failure.details.entry as OwnEntryState | null | undefined) ?? null,
            tileChangedAt: typeof failure.details.tileChangedAt === 'string' ? failure.details.tileChangedAt : null,
          });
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
  const live = entry !== null && !entry.removed ? entry : null;
  /** In this server's gallery, as the copy is now (or, with no copy, as it was offered). */
  const offered = live !== null && (prepared === null || live.same);
  /** A new version of an entry offered before: the one-step path. */
  const update = live !== null && prepared !== null && !live.same;
  const copyState: StageState = prepared ? 'done' : working ? 'waits' : 'open';
  const serverState: StageState = offered ? 'done' : prepared ? 'open' : 'later';
  const tileChangedAt = prepared ? prepared.tileChangedAt : copy.kind === 'none' ? copy.tileChangedAt : null;
  const makingText = place === 'chat' ? t('The builder is making the copy.') : t('The builder is making the copy. You can close this: you hear it in your notices when the copy is ready.');
  const outdated = copyOutdated(tileChangedAt, prepared?.preparedAt ?? null, live?.offeredAt ?? null);

  // The entry with its latest proposal and what a new one starts from, again with every `library` event.
  const [full, setFull] = useState<LibraryEntryFull | null>(null);
  const [fullError, setFullError] = useState<string | null>(null);
  const [fullReloads, setFullReloads] = useState(0);
  const fullId = proposals && live ? live.id : null;
  const fullVersion = live?.version ?? 0;
  useEffect(() => {
    if (fullId === null) return;
    let current = true;
    client.libraryEntry(fullId, language()).then(
      (loaded) => current && (setFull(loaded), setFullError(null)),
      (failure: unknown) => current && setFullError(errorSentence(failure)),
    );
    return () => {
      current = false;
    };
  }, [client, fullId, fullVersion, state.libraryStamp, fullReloads]);
  const shown = full !== null && live !== null && full.id === live.id && full.version === live.version ? full : null;
  /** Why the proposal of a new version did not go, after its offer did: said at stage 3. */
  const [carried, setCarried] = useState<string | null>(null);

  return (
    <div className="copy-path" data-place={place}>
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
      {outdated && (copy.kind === 'none' || copy.kind === 'prepared') && (
        <div className="copy-outdated" data-testid="copy-outdated">
          <p>{offered && live ? t('Your tile changed since you offered version {version}.', { version: live.version }) : t('Your tile changed since this copy was made.')}</p>
          {working ? (
            <p className="copy-working" role="status">
              <SpinnerIcon size={12} /> {makingText}
            </p>
          ) : (
            <button type="button" className="button button-primary" disabled={asking} onClick={() => void request(prepareRequest(name))}>
              <WrenchIcon size={13} />
              {t('Make a new copy')}
            </button>
          )}
        </div>
      )}
      {update && prepared && live && (
        <UpdatePath
          place={place}
          name={name}
          title={title}
          client={client}
          tokens={tokens}
          prepared={prepared}
          entry={live}
          full={shown}
          loading={proposals && shown === null && fullError === null}
          changed={changed}
          working={working}
          now={now}
          onFix={() => void request(fixRequest(name))}
          onDone={(proposeError) => {
            setCarried(proposeError);
            reload();
          }}
          onChanged={(next) => {
            shownHash.current = next.shown;
            setCopy({ kind: 'prepared', offer: next });
            setChanged((n) => n + 1);
          }}
        />
      )}
      {!update && (copy.kind === 'none' || copy.kind === 'prepared') && (
        <ol className="copy-stages">
          <Stage n={1} stage="copy" state={copyState} title={t('A copy with made-up data')} at={prepared ? relativeTime(prepared.preparedAt, now) : null}>
            {prepared === null ? (
              working ? (
                <p className="copy-working" role="status">
                  <SpinnerIcon size={12} /> {makingText}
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
              <CopyView offer={prepared} title={title} tokens={tokens} changed={changed > 0} working={working} folded={place === 'chat'} onFix={() => void request(fixRequest(name))} />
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
              entry={offered ? live : null}
              shown={offered ? shown : null}
              loadError={fullError}
              carried={carried}
              working={working}
              onPin={() => void request(pinRequest(name))}
              onStale={() => setFullReloads((n) => n + 1)}
            />
          )}
        </ol>
      )}
      {update && askError && (
        <p className="form-error" role="alert">
          {askError}
        </p>
      )}
    </div>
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
function CopyView({
  offer,
  title,
  tokens,
  changed,
  working,
  folded,
  onFix,
  changes,
}: {
  offer: PreparedOffer;
  title: string;
  tokens: ThemeTokens;
  changed: boolean;
  working: boolean;
  /** The copy live with its example is folded at first (in the chat), and made only once opened. */
  folded: boolean;
  onFix: () => void;
  changes?: CopyChanges;
}) {
  /** Where the preview puts "Try it": below it, but before the frame in the page. */
  const [trySlot, setTrySlot] = useState<HTMLElement | null>(null);
  const [unfolded, setUnfolded] = useState(false);
  const card = (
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
  );
  const problems = offer.problems;
  const warnings = offer.warnings ?? [];
  const playbook = offer.files.some((f) => f.path === PLAYBOOK_FILE);
  return (
    <div className="copy-view">
      {changed && (
        <p className="panel-notice" data-tone="muted" role="status">
          <AlertIcon size={14} />
          <span>{t('The copy changed since it was shown. This is the copy as it is now: look at it again before you offer it.')}</span>
        </p>
      )}
      {changes ? (
        <>
          <p className="copy-subhead">{t('What changed since version {version}:', { version: changes.since })}</p>
          <ul className="script-notes" data-testid="copy-changes">
            {changeLines(changes).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </>
      ) : folded ? (
        <details className="copy-live" data-testid="copy-live" onToggle={(event) => setUnfolded(event.currentTarget.open)}>
          <summary>{t('The copy as others get it: {title}', { title: offer.title || title })}</summary>
          {unfolded && card}
        </details>
      ) : (
        card
      )}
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
      {playbook && (
        <p className="field-hint" data-testid="copy-playbook">
          {t('It brings its instructions for the assistant (playbook.md), which you can read below with every file. Others get them only through the gallery shared with everyone: a take from this server’s gallery leaves them out.')}
        </p>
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
        <summary>{changes ? t('Look at every file') : t('Every file of the copy')}</summary>
        {offer.files.map((file) => (
          <OfferFile key={file.path} path={file.path} content={file.content} problems={problems.filter((p) => p.file === file.path)} />
        ))}
      </details>
    </div>
  );
}

/** What a new copy changes against the version offered last, in words, as the take dialog tells an update. */
function changeLines(changes: CopyChanges): string[] {
  const lines: string[] = [];
  if (changes.page) lines.push(t('Its page changes.'));
  if (changes.card) lines.push(t('Its title or description changes.'));
  if (changes.example) lines.push(t('Its made-up example data changes.'));
  for (const script of changes.scripts) lines.push(scriptLine(script));
  if (changes.secretsAdded.length > 0) lines.push(t('It newly asks for {names}.', { names: joinAnd(changes.secretsAdded) }));
  if (changes.secretsRemoved.length > 0) lines.push(t('It no longer asks for {names}.', { names: joinAnd(changes.secretsRemoved) }));
  if (changes.playbook) lines.push(t('Its instructions for the assistant change.'));
  if (changes.hostsAdded.length > 0) lines.push(t('Its scripts newly contact {hosts}.', { hosts: joinAnd(changes.hostsAdded) }));
  if (changes.dataVersion) lines.push(t('It keeps its data in a newer form (version {version}, before {before}).', { version: changes.dataVersion.to, before: changes.dataVersion.from }));
  if (changes.scripts.length === 0 && changes.secretsAdded.length === 0 && changes.secretsRemoved.length === 0 && changes.hostsAdded.length === 0) {
    lines.push(t('Its scripts, the secrets it asks for and the addresses it contacts stay as they are.'));
  }
  if (lines.length === 1 && !changes.page && !changes.card && !changes.example && !changes.dataVersion && !changes.playbook) lines.unshift(t('Only its settings change.'));
  return lines;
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
  const server = useOffer(name, client, changed, onChanged, onDone);
  const { error, setError } = server;
  const [withdrawing, setWithdrawing] = useState<'asking' | 'busy' | null>(null);
  const problems = prepared?.problems ?? [];

  const [sending, setSending] = useState(false);
  const offer = async (copy: PreparedOffer) => {
    setSending(true);
    if (await server.offer(copy)) onDone();
    setSending(false);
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
      {removed && entry && (
        <div className="panel-notice" data-tone="danger" role="alert">
          <AlertIcon size={14} />
          <p>{t('An administrator removed your entry of this tile from the gallery, so it gets no new version. Withdraw it first; your next offer is then a new entry.')}</p>
          <button type="button" className="button button-small" disabled={withdrawing === 'busy'} onClick={() => void withdraw(entry.id)}>
            {withdrawing === 'busy' && <SpinnerIcon size={12} />} {t('Withdraw it')}
          </button>
        </div>
      )}
      <ServerConsent offer={server} blocked={problems.length > 0 || removed} problems={problems.length > 0} />
      <button
        type="button"
        className="button button-primary copy-commit"
        disabled={!prepared || !server.agreed || sending || problems.length > 0 || removed}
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

/**
 * A new version of an entry offered before, as one step: the new copy told as what changed, this
 * server's gallery with its consent ticked again, and, when the idea went to the gallery for everyone
 * before (taken there, or a proposal not ended), the gallery for everyone with last time's card and
 * the proposal's consent. One button offers it and proposes it; the version of the idea rises by
 * itself, and a proposal that has not ended is replaced by this one. A proposal that does not go after
 * the offer went is said at stage 3 (`onDone`).
 */
function UpdatePath({
  place,
  name,
  title,
  client,
  tokens,
  prepared,
  entry,
  full,
  loading,
  changed,
  working,
  now,
  onFix,
  onDone,
  onChanged,
}: {
  place: CopyPlace;
  name: string;
  title: string;
  client: BoardClient;
  tokens: ThemeTokens;
  prepared: PreparedOffer;
  entry: OwnEntryState;
  /** The entry with its proposal and card; null without proposals, or while it loads (`loading`). */
  full: LibraryEntryFull | null;
  loading: boolean;
  changed: number;
  working: boolean;
  now: number;
  onFix: () => void;
  onDone: (proposeError: string | null) => void;
  onChanged: (next: PreparedOffer) => void;
}) {
  const next = entry.version + 1;
  const server = useOffer(name, client, changed, onChanged, () => onDone(null));
  const proposal = full?.proposal ?? null;
  const card = full?.proposalCard ?? null;
  const again = card !== null && proposal !== null && (proposal.state === 'merged' || proposal.state === 'waiting' || proposal.state === 'sent');
  const everyoneId = useId();
  const [everyone, setEveryone] = useState(false);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState<CardText | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setEveryone(false), [changed]);
  const problems = prepared.problems;
  const ready = server.agreed && problems.length === 0 && !loading && (!again || everyone);

  const go = async () => {
    setBusy(true);
    const made = await server.offer(prepared);
    if (!made) {
      setBusy(false);
      return;
    }
    let failed: string | null = null;
    if (again && card) {
      try {
        const body = proposalBody(text ?? cardText(card), card.version, made);
        // A project whose folder goes along needs what it is for: the gallery's sentence of it, else the record's.
        if (made.project) {
          const standing = (await client.contributionStanding(made.id)).project;
          const purpose = standing?.gallery ?? (made.project.purpose ? { en: made.project.purpose, de: null } : null);
          if (standing && standing.kind !== 'there' && purpose) body.purpose = purpose;
        }
        const folder = await client.contribute(made.id, body);
        await client.propose(made.id, { ...body, hash: folder.hash });
      } catch (failure) {
        failed = proposalError(failure);
      }
    }
    setBusy(false);
    onDone(failed);
  };

  return (
    <div className="copy-update" data-testid="copy-update">
      <ol className="copy-stages">
        <Stage n={1} stage="copy" state="done" title={t('A new copy, version {version}', { version: next })} at={relativeTime(prepared.preparedAt, now)}>
          <CopyView offer={prepared} title={title} tokens={tokens} changed={changed > 0} working={working} folded={place === 'chat'} onFix={onFix} changes={prepared.changes ?? undefined} />
        </Stage>
        <Stage n={2} stage="server" state="open" title={t('Version {version} in this server’s gallery', { version: next })}>
          <p className="share-hint">{t('Copies people took keep their version until they say yes to this one.')}</p>
          <ServerConsent offer={server} blocked={problems.length > 0} problems={problems.length > 0} />
        </Stage>
        {again && card && (
          <Stage n={3} stage="everyone" state="open" title={t('Version {version} for everyone too', { version: next })}>
            <p className="share-hint" data-testid="last-card">
              {card.credit
                ? t('With last time’s card: “{title}”, credited to {name}.', { title: card.en.title, name: card.credit })
                : t('With last time’s card: “{title}”, credited to nobody.', { title: card.en.title })}{' '}
              {!editing && (
                <button
                  type="button"
                  className="link-button"
                  onClick={() => {
                    setText(text ?? cardText(card));
                    setEditing(true);
                  }}
                >
                  {t('Change the card')}
                </button>
              )}
            </p>
            {proposal && proposal.state !== 'merged' && <p className="share-hint">{t('It takes the place of your proposal that has not ended yet.')}</p>}
            {editing && text && <CardFields value={text} onChange={setText} nameFixed={card.nameFixed} />}
            <label className="offer-consent-choice" data-testid="everyone-consent">
              <input type="checkbox" checked={everyone} disabled={problems.length > 0} aria-describedby={everyoneId} onChange={(event) => setEveryone(event.target.checked)} />
              <span>
                {galleryProposalConsentText()}
                {prepared.project && <span data-testid="consent-project"> {galleryProjectConsentText(prepared.project)}</span>}
              </span>
            </label>
            <p id={everyoneId} className="share-hint">
              {t('Consent text, version {version}. It is kept with the proposal.', { version: GALLERY_PROPOSAL_CONSENT_VERSION })}
            </p>
          </Stage>
        )}
      </ol>
      <div className="copy-foot">
        {place === 'dialog' && (
          <button
            type="button"
            className="button"
            onClick={(event) => {
              event.currentTarget.closest('dialog')?.close();
            }}
          >
            {t('Not now')}
          </button>
        )}
        <button type="button" className="button button-primary copy-commit" disabled={!ready || busy} onClick={() => void go()}>
          {busy && <SpinnerIcon size={13} />}
          {again ? t('Offer version {version} and propose it', { version: next }) : t('Offer version {version}', { version: next })}
        </button>
      </div>
      {server.error && (
        <p className="form-error" role="alert">
          {server.error}
        </p>
      )}
    </div>
  );
}

/**
 * Offering a copy to this server's gallery, with its consent: the tick (unticked each time the copy
 * changed while shown), the text the hub asks for when it changed after this page was made (409
 * consent_outdated), and what the hub said otherwise. `offer` answers the new version of the entry, or
 * null when it did not go (a copy that changed meanwhile is shown again by `onChanged`).
 */
function useOffer(name: string, client: BoardClient, changed: number, onChanged: (next: PreparedOffer) => void, onGone: () => void) {
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [consent, setConsent] = useState<{ version: string; text: string } | null>(null);
  useEffect(() => setAgreed(false), [changed]);
  const offer = async (copy: PreparedOffer): Promise<LibraryEntryFull | null> => {
    setError(null);
    try {
      const made = await client.offerWidget(name, copy.shown, consent?.version ?? LIBRARY_CONSENT_VERSION);
      setAgreed(false);
      return made;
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
        onGone();
      } else {
        setError(offerErrorText(failure));
      }
      return null;
    }
  };
  return { agreed, setAgreed, error, setError, consent, offer };
}

/** The consent to this server's gallery: its full text, its version, and its tick. */
function ServerConsent({ offer, blocked, problems }: { offer: ReturnType<typeof useOffer>; blocked: boolean; problems: boolean }) {
  const consentId = useId();
  const { consent, agreed, setAgreed } = offer;
  return (
    <>
      {consent && <p className="dialog-notice">{t('The text of the consent changed on the server. Read it again before you offer:')}</p>}
      <label className="offer-consent-choice" data-testid="server-consent">
        <input type="checkbox" checked={agreed} disabled={blocked} aria-describedby={consentId} onChange={(event) => setAgreed(event.target.checked)} />
        <span>{consent ? consent.text : consentText()}</span>
      </label>
      <p id={consentId} className="share-hint">
        {problems ? t('It can be offered once nothing has to change any more.') : t('Consent text, version {version}. It is kept with your offer.', { version: consent?.version ?? LIBRARY_CONSENT_VERSION })}
      </p>
    </>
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
    if (error.code === 'proposal_sending') return t('This tile’s proposal is being sent right now. Try again in a moment.');
    if (error.code === 'name_fixed' || error.code === 'version') return t('The gallery’s side of this idea changed meanwhile. The card says how it is now: try again.');
    if (error.code === 'too_many_proposals') return t('Five of your proposals wait for the administrator already. Take one back, or wait until they are answered.');
    if (error.code === 'proposals_full') return t('Many proposals wait on this server already. Try again later.');
    if (error.code === 'consent_outdated') return t('The consent text has changed. Close this and open it again to read the current one.');
  }
  return errorSentence(error);
}

/**
 * Stage 3: the entry in this server's gallery proposed for the gallery for everyone, or where its
 * proposal stands. `entry` is null until stage 2 is done; `shown` is it with its proposal and card,
 * null while it loads. A proposal whose send failed because the gallery has the version already waits
 * with that said, and is proposed again here as the next version (it replaces the waiting one).
 */
function EveryoneStage({
  client,
  state,
  entry,
  shown,
  loadError,
  carried,
  working,
  onPin,
  onStale,
}: {
  client: BoardClient;
  state: ClientState;
  entry: OwnEntryState | null;
  shown: LibraryEntryFull | null;
  loadError: string | null;
  /** Why the proposal of the version just offered did not go. */
  carried: string | null;
  working: boolean;
  onPin: () => void;
  /** The gallery's side changed: the entry is loaded again. */
  onStale: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title = t('In the gallery for everyone');

  if (!entry) {
    return (
      <Stage n={3} stage="everyone" state="later" title={title}>
        <p className="share-hint">{t('Public, under an open licence. Possible once it is in this server’s gallery.')}</p>
      </Stage>
    );
  }
  if (!shown) {
    return (
      <Stage n={3} stage="everyone" state="open" title={title}>
        {loadError ? (
          <p className="form-error" role="alert">
            {loadError}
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
      setError(takeBackError(failure));
    } finally {
      setBusy(false);
    }
  };
  const errors = (
    <>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
  const form = (
    <EveryoneForm key={`${shown.id}@${shown.version}`} client={client} state={state} entry={shown} card={shown.proposalCard ?? null} carried={carried} working={working} onPin={onPin} onStale={onStale} />
  );
  if (proposal && proposalOpen(proposal)) {
    const again = proposal.state === 'waiting' && proposal.galleryHas !== null;
    return (
      <Stage n={3} stage="everyone" state={again ? 'open' : 'waits'} title={title}>
        <ProposalLine proposal={proposal} deciding={state.admin} />
        {proposal.state === 'waiting' && (
          <button type="button" className="button button-small" disabled={busy} onClick={() => void takeBack()}>
            {busy && <SpinnerIcon size={12} />} {t('Take it back')}
          </button>
        )}
        {errors}
        {again && form}
      </Stage>
    );
  }
  if (proposal?.state === 'merged' && proposal.entryVersion === shown.version) {
    return (
      <Stage n={3} stage="everyone" state="done" title={title}>
        <ProposalLine proposal={proposal} deciding={state.admin} />
      </Stage>
    );
  }
  return (
    <Stage n={3} stage="everyone" state="open" title={title}>
      {proposal && <ProposalLine proposal={proposal} deciding={state.admin} />}
      {form}
    </Stage>
  );
}

/** Why a proposal could not be taken back. */
export function takeBackError(failure: unknown): string {
  return failure instanceof HubError && failure.code === 'not_waiting' ? t('It is being sent or was sent already, so it can no longer be taken back here.') : errorSentence(failure);
}

/** Where the proposal stands, with the administrator's sentence or the check's faults, and its link at the gallery. */
function ProposalLine({ proposal, deciding }: { proposal: ProposalView; deciding: boolean }) {
  return (
    <div className="copy-proposal" data-testid="proposal" data-state={proposal.state} data-proposal={proposal.id}>
      <p role="status">{proposalStateText(proposal.state, deciding)}</p>
      {proposal.galleryHas !== null && (
        <p className="gallery-proposal-reason" data-testid="gallery-has">
          {t('It could not be sent: the gallery has version {version} of it already. Propose it again as the next version.', { version: proposal.galleryHas })}
        </p>
      )}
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

/** The card of an idea as the dialog's fields hold it. */
interface CardText {
  name: string;
  credit: string;
  enTitle: string;
  enDescription: string;
  deTitle: string;
  deDescription: string;
}

/** Last time's card, in the fields. */
function cardText(card: ProposalCard): CardText {
  return {
    name: card.name,
    credit: card.credit ?? '',
    enTitle: card.en.title,
    enDescription: card.en.description,
    deTitle: card.de?.title ?? '',
    deDescription: card.de?.description ?? '',
  };
}

function cardReady(text: CardText): boolean {
  const german = text.deTitle.trim() !== '' || text.deDescription.trim() !== '';
  return NAME.test(text.name) && text.enTitle.trim() !== '' && text.enDescription.trim() !== '' && (!german || (text.deTitle.trim() !== '' && text.deDescription.trim() !== ''));
}

/** What the person proposes: the card, the idea's version (never typed), the entry's version, its tags and the project the consent named. */
function proposalBody(text: CardText, version: number, entry: LibraryEntryFull): ContributionRequest {
  const german = text.deTitle.trim() !== '' || text.deDescription.trim() !== '';
  return {
    consent: GALLERY_PROPOSAL_CONSENT_VERSION,
    name: text.name,
    credit: text.credit.trim() || null,
    version,
    entryVersion: entry.version,
    en: { title: text.enTitle.trim(), description: text.enDescription.trim() },
    de: german ? { title: text.deTitle.trim(), description: text.deDescription.trim() } : null,
    tags: entry.tags,
    ...(entry.project ? { project: entry.project.digest } : {}),
  };
}

/** The card's fields: the idea's name (fixed once the gallery took it), the credit, and the texts in English and German. */
function CardFields({ value, onChange, nameFixed }: { value: CardText; onChange: (next: CardText) => void; nameFixed: boolean }) {
  const set = (field: keyof CardText) => (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange({ ...value, [field]: event.target.value });
  return (
    <>
      <div className="copy-fields">
        <label className="field">
          <span className="field-label">{t('Name of the idea')}</span>
          <input className="input" value={value.name} maxLength={40} spellCheck={false} readOnly={nameFixed} onChange={set('name')} aria-invalid={!NAME.test(value.name)} />
          <small className="field-hint">{nameFixed ? t('The gallery has the idea under this name, so it stays.') : t('Its folder in the gallery: lowercase letters, digits and hyphens.')}</small>
        </label>
        <label className="field">
          <span className="field-label">{t('Credit me as (optional)')}</span>
          <input className="input" value={value.credit} maxLength={CREDIT_MAX} placeholder={t('Your name, or leave it empty')} onChange={set('credit')} />
          <small className="field-hint">{t('Exactly as you type it, or no name at all. Nothing else of you goes with the idea: not your handle, your address or this server’s.')}</small>
        </label>
        <label className="field">
          <span className="field-label">{t('Title')}</span>
          <input className="input" value={value.enTitle} maxLength={TITLE_MAX} onChange={set('enTitle')} />
        </label>
        <label className="field">
          <span className="field-label">{t('Title in German (optional)')}</span>
          <input className="input" value={value.deTitle} maxLength={TITLE_MAX} onChange={set('deTitle')} />
        </label>
        {/* A text area's name is its label alone, not its text as well. */}
        <label className="field">
          <span className="field-label">{t('Description')}</span>
          <textarea className="input" aria-label={t('Description')} value={value.enDescription} maxLength={DESCRIPTION_MAX} rows={3} onChange={set('enDescription')} />
        </label>
        <label className="field">
          <span className="field-label">{t('Description in German (optional)')}</span>
          <textarea className="input" aria-label={t('Description in German (optional)')} value={value.deDescription} maxLength={DESCRIPTION_MAX} rows={3} onChange={set('deDescription')} />
        </label>
      </div>
      <small className="field-hint" data-testid="contribute-english-hint">
        {t('The title and description are in English: everyone who looks at the gallery reads this card. They start as your tile’s own, which may be in another language.')}
      </small>
    </>
  );
}

/**
 * The card of the idea, filled in: last time's card when there was a proposal, else the tile's title
 * and text and the person's name to be credited by. The idea's version is the hub's (`card`), never
 * typed; its name stays once the gallery took it. The project's purpose for a tile whose project goes
 * with it. Then the proposal's consent, and one button that makes the folder and proposes exactly it.
 */
function EveryoneForm({
  client,
  state,
  entry,
  card,
  carried,
  working,
  onPin,
  onStale,
}: {
  client: BoardClient;
  state: ClientState;
  entry: LibraryEntryFull;
  card: ProposalCard | null;
  carried: string | null;
  working: boolean;
  onPin: () => void;
  onStale: () => void;
}) {
  const consentId = useId();
  const [text, setText] = useState<CardText>(() =>
    card
      ? cardText(card)
      : { name: entry.widget, credit: state.me?.name ?? '', enTitle: entry.title, enDescription: entry.description, deTitle: '', deDescription: '' },
  );
  const version = card?.version ?? 1;
  // The project's purpose, for a tile whose project goes with it.
  const [standing, setStanding] = useState<ContributionStanding['project'] | 'loading' | 'unknown'>(entry.project ? 'loading' : null);
  const [purposeEn, setPurposeEn] = useState(entry.project?.purpose ?? '');
  const [purposeDe, setPurposeDe] = useState('');
  /** The hub asked for the purpose although the page thought only the tile goes (the gallery changed meanwhile). */
  const [purposeAsked, setPurposeAsked] = useState(false);
  const [purposeFault, setPurposeFault] = useState<{ field: 'en' | 'de'; text: string } | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(carried);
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
  const ready = cardReady(text) && standing !== 'loading' && (!purposeShown || purposeEn.trim() !== '') && agreed;

  const typed = (): ContributionRequest => ({
    ...proposalBody(text, version, entry),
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
      await client.propose(entry.id, { ...typed(), hash: made.hash });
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
      } else {
        setError(proposalError(failure));
        if (failure instanceof HubError && (failure.code === 'version' || failure.code === 'name_fixed')) onStale();
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="copy-everyone">
      <p className="share-hint">{t('The copy in this server’s gallery goes, with the card below. This server’s administrator looks at it first.')}</p>
      <CardFields value={text} onChange={setText} nameFixed={card?.nameFixed ?? false} />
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
        {path === PLAYBOOK_FILE && <span className="code-file-label">{t('Instructions for the assistant')}</span>}
        <span className="code-file-size">{sizeText(size)}</span>
        {problems.length > 0 && (
          <span className="code-file-problems">
            <AlertIcon size={12} /> {t('{n} problem|{n} problems', { n: problems.length })}
          </span>
        )}
      </summary>
      {open && (
        <pre className={path === PLAYBOOK_FILE ? 'code-file-text code-lines playbook-lines' : 'code-file-text code-lines'} tabIndex={0} aria-label={path}>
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
