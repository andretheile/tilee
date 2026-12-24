// Server mode, administrators only, on a hub with the gallery's App: the settings' tab "Proposed for
// everyone". How the App stands in one sentence when it does not work, then every proposal with its
// tile's title, the handle, when, and where it stands. Opening one shows its preview where every
// preview runs and its files file by file, as the person saw them, with "Send to the gallery" and
// "Decline" (with an optional sentence for the person) while it waits, and the link and "Merge" once
// it is sent. The list loads again with the `library` event.

import { useCallback, useEffect, useState } from 'react';
import type { AdminProposal, AdminProposalFull, ProposalFailure, ProposalsResponse } from '../shared/index.ts';
import { errorSentence, HubError, type BoardClient, type ClientState } from '../client.ts';
import { proposalStateText } from '../gallery.ts';
import { fullTime, relativeTime, useNow, useThemeTokens } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { BackIcon, SpinnerIcon } from './icons.tsx';
import { OfferFile } from './ShareCopies.tsx';
import { PreviewFrame } from './Preview.tsx';

/** The bound of the administrator's sentence when declining (PROPOSAL_LIMITS.reason). */
const REASON_MAX = 300;

/** Why the host did not do it, in one sentence with its status; never more of what it said than its own message. */
export function failureText(failure: ProposalFailure): string {
  const status = failure.status ?? '–';
  switch (failure.code) {
    case 'token':
      return t('GitHub refused the App’s key or token (status {status}), or the App may not write to the repository. Check the App and its installation.', { status });
    case 'repository':
      return t('GitHub does not show the repository to the App (status {status}): it is not there, or the App is not installed on it.', { status });
    case 'redirect':
      return t('GitHub answered with a redirect (status {status}), which is never followed.', { status });
    case 'timeout':
      return t('GitHub did not answer in time. Try again later.');
    case 'too_large':
      return t('GitHub’s answer was larger than taken. Try again later.');
    case 'network':
      return t('GitHub could not be reached. Try again later.');
    case 'invalid':
      return t('GitHub’s answer was not what was asked for (status {status}).', { status });
    case 'version':
      return t('The gallery has version {version} of this tile already, so this one was not sent.', { version: failure.detail });
    case 'branch':
      return t('A branch {branch} that is not this proposal’s is at the gallery, so it was not sent.', { branch: failure.detail });
    case 'merge':
      return t('GitHub did not merge it (status {status}): {message}', { status, message: failure.detail || '–' });
    case 'send_time':
      return t('Sending took longer than {seconds} seconds, so it stopped and waits again. Try again later.', { seconds: failure.detail });
    case 'tree_truncated':
      return t('GitHub did not list the whole gallery, so the tiles this change of a project touches cannot all be named. It was not sent.');
    case 'project_version':
      return t('The gallery has version {version} of this tile’s project already, so this one was not sent.', { version: failure.detail });
    default:
      return t('GitHub answered status {status}.', { status });
  }
}

function errorText(error: unknown): string {
  if (error instanceof HubError) {
    const failure = error.details.failure as ProposalFailure | undefined;
    if ((error.code === 'send_failed' || error.code === 'merge_failed') && failure) return failureText(failure);
    if (error.code === 'sending') return t('It is being sent right now.');
    if (error.code === 'not_waiting') return t('It does not wait for an answer any more.');
    if (error.code === 'not_sent') return t('It is not open at the gallery.');
    if (error.code === 'invalid_reason') return t('A reason is plain text on one line, at most 300 characters.');
    if (error.code === 'unknown_proposal') return t('That proposal is not there any more.');
  }
  return errorSentence(error);
}

/** The proposal the bell's entry asked to open, until Proposals opens it. */
let asked: string | null = null;
const ASKED = 'tilee:proposal-asked';

/** Opens one proposal in Settings, Proposals (the bell's entry of a proposal that waits to be sent). */
export function askProposal(id: string): void {
  asked = id;
  window.dispatchEvent(new Event(ASKED));
}

function takeAsked(): string | null {
  const id = asked;
  asked = null;
  return id;
}

export function ProposalsSettings({ state, client }: { state: ClientState; client: BoardClient }) {
  const [data, setData] = useState<ProposalsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(takeAsked);
  useEffect(() => {
    const opened = () => setOpen(takeAsked());
    window.addEventListener(ASKED, opened);
    return () => window.removeEventListener(ASKED, opened);
  }, []);
  const now = useNow(60_000);

  const load = useCallback(async () => {
    try {
      setData(await client.adminProposals());
      setError(null);
    } catch (failure) {
      setError(errorText(failure));
    }
  }, [client]);
  useEffect(() => {
    void load();
  }, [load, state.libraryStamp]);

  if (!data) return <p className="share-hint settings-body">{error ?? t('Loading…')}</p>;
  if (open) return <ProposalOpened id={open} state={state} client={client} onBack={() => setOpen(null)} onChanged={load} />;
  const { account, proposals } = data;
  return (
    <div className="settings-body proposals" data-testid="proposals">
      <p className="field-hint">
        {t('Tiles people of this server propose for the gallery shared with everyone, at {repository}. Look at each before you send it: it is proposed publicly there, named as proposed by its person’s handle.', { repository: account.repository })}
      </p>
      {account.failure && (
        <p className="dialog-notice" role="alert" data-testid="account-failure">
          {failureText(account.failure)}
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {proposals.length === 0 ? (
        <p className="share-hint">{t('Nothing is proposed yet.')}</p>
      ) : (
        <ul className="inv-list" aria-label={t('Proposed for everyone')}>
          {proposals.map((proposal) => (
            <li key={proposal.id} className="inv proposal-row" data-state={proposal.state} data-proposal={proposal.id}>
              <span className="inv-text">
                <span className="inv-name">{proposal.title}</span>
                <span className="inv-sub" title={fullTime(proposal.madeAt)}>
                  {proposal.handle ? t('by {handle}, {when}', { handle: proposal.handle, when: relativeTime(proposal.madeAt, now) }) : t('by a deleted account, {when}', { when: relativeTime(proposal.madeAt, now) })}
                </span>
                <span className="inv-sub">
                  {proposalStateText(proposal.state, true)}
                  {proposal.checkFailedAt && ` ${t('The gallery has not answered since {when}.', { when: fullTime(proposal.checkFailedAt) })}`}
                </span>
              </span>
              <button type="button" className="button button-small" onClick={() => setOpen(proposal.id)}>
                {t('Open')}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ProposalOpened({ id, state, client, onBack, onChanged }: { id: string; state: ClientState; client: BoardClient; onBack: () => void; onChanged: () => Promise<void> }) {
  const [full, setFull] = useState<AdminProposalFull | null>(null);
  const [busy, setBusy] = useState<'send' | 'merge' | 'decline' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState('');
  const tokens = useThemeTokens(state.board?.theme);

  const load = useCallback(async () => {
    try {
      setFull(await client.adminProposal(id));
    } catch (failure) {
      setError(errorText(failure));
    }
  }, [client, id]);
  useEffect(() => {
    void load();
  }, [load, state.libraryStamp]);

  const act = async (action: 'send' | 'merge' | 'decline') => {
    setBusy(action);
    setError(null);
    try {
      const proposal: AdminProposal = await client.proposalAction(id, action, action === 'decline' ? reason.trim() : undefined);
      setFull((before) => (before ? { ...before, ...proposal } : before));
      setDeclining(false);
    } catch (failure) {
      setError(errorText(failure));
      const after = failure instanceof HubError ? (failure.details.proposal as AdminProposal | undefined) : undefined;
      if (after) setFull((before) => (before ? { ...before, ...after } : before));
    } finally {
      setBusy(null);
      void onChanged();
    }
  };

  return (
    <div className="settings-body proposal-opened" data-testid="proposal-opened">
      <button type="button" className="button button-small" onClick={onBack}>
        <BackIcon size={12} /> {t('All proposals')}
      </button>
      {!full ? (
        <p className="share-hint">{error ?? t('Loading…')}</p>
      ) : (
        <>
          <section className="settings-section">
            <h3 className="settings-heading">{full.title}</h3>
            <p className="field-hint">
              {full.handle ? t('tiles/{name}/, version {version}, proposed by {handle} {when}.', { name: full.name, version: full.version, handle: full.handle, when: fullTime(full.madeAt) }) : t('tiles/{name}/, version {version}, proposed by an account deleted since, {when}.', { name: full.name, version: full.version, when: fullTime(full.madeAt) })}
            </p>
            <p role="status" data-testid="proposal-state" data-state={full.state}>
              {proposalStateText(full.state, true)}
              {full.replaces !== null && ` ${t('It replaces version {version} at the gallery.', { version: full.replaces })}`}
            </p>
            {full.project && (
              <p className="field-hint" data-testid="proposal-project">
                {full.project.kind === 'there'
                  ? t('It runs the project {name}, which the gallery has as it is: only the tile goes.', { name: full.project.name })
                  : full.project.kind === 'new'
                    ? t('It runs the project {name}, which the gallery does not have: projects/{name}/ goes with it, version {version}.', { name: full.project.name, version: full.project.to })
                    : t('It runs the project {name}, which the gallery has at another lock or with other hosts: projects/{name}/ goes with it as version {version}, replacing version {from}, for every tile that names it.', { name: full.project.name, version: full.project.to, from: full.project.from ?? 0 })}
              </p>
            )}
            {full.checkFailedAt && <p className="field-hint">{t('The gallery has not answered since {when}; this is what it said before.', { when: fullTime(full.checkFailedAt) })}</p>}
            {full.state === 'declined' && full.reason && <p className="field-hint">{t('Your sentence: “{reason}”', { reason: full.reason })}</p>}
            {full.failure && full.state === 'waiting' && (
              <p className="dialog-notice" role="alert" data-testid="proposal-failure">
                {failureText(full.failure)}
              </p>
            )}
            {full.link && (
              <p>
                <a href={full.link} target="_blank" rel="noopener noreferrer" data-testid="proposal-link">
                  {/* i18n-ignore: an address */}
                  {full.link}
                </a>
              </p>
            )}
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <div className="proposal-actions">
              {full.state === 'waiting' && !declining && (
                <>
                  <button type="button" className="button button-primary" disabled={busy !== null} onClick={() => void act('send')}>
                    {busy === 'send' && <SpinnerIcon size={13} />}
                    {t('Send to the gallery')}
                  </button>
                  <button type="button" className="button" disabled={busy !== null} onClick={() => setDeclining(true)}>
                    {t('Decline')}
                  </button>
                </>
              )}
              {full.state === 'sent' && (
                <button type="button" className="button button-primary" disabled={busy !== null} onClick={() => void act('merge')}>
                  {busy === 'merge' && <SpinnerIcon size={13} />}
                  {t('Merge')}
                </button>
              )}
            </div>
            {declining && full.state === 'waiting' && (
              <form
                className="field proposal-decline"
                onSubmit={(event) => {
                  event.preventDefault();
                  void act('decline');
                }}
              >
                <label className="field-label" htmlFor="proposal-reason">
                  {t('A sentence for the person (optional)')}
                </label>
                <input id="proposal-reason" className="input" value={reason} maxLength={REASON_MAX} onChange={(event) => setReason(event.target.value)} />
                <div className="inline-form">
                  <button type="submit" className="button button-danger" disabled={busy !== null}>
                    {busy === 'decline' && <SpinnerIcon size={13} />}
                    {t('Decline')}
                  </button>
                  <button type="button" className="button" disabled={busy !== null} onClick={() => setDeclining(false)}>
                    {t('Cancel')}
                  </button>
                </div>
              </form>
            )}
          </section>
          {full.preview && (
            <section className="settings-section">
              <h3 className="settings-heading">{t('Preview')}</h3>
              <div className="tile gallery-preview proposal-preview" data-live="">
                <PreviewFrame key={full.id} url={full.preview} name={full.name} example={full.example} title={full.title} tokens={tokens} onStale={() => void load()} tryIn={null} />
              </div>
            </section>
          )}
          {full.files.length > 0 && (
            <section className="settings-section">
              <h3 className="settings-heading">{t('Every file of {name}/', { name: full.name })}</h3>
              {full.files.map((file) => (
                <OfferFile key={file.path} path={file.path} content={file.content} problems={full.problems.filter((p) => p.file === file.path)} />
              ))}
            </section>
          )}
          {full.project && full.projectFiles.length > 0 && (
            <section className="settings-section" data-testid="proposal-project-files">
              <h3 className="settings-heading">{t('Every file of projects/{name}/', { name: full.project.name })}</h3>
              <p className="field-hint">{t('Its packages come from PyPI at exactly these versions and hashes, and it may reach only these hosts. Look at the package and the hosts before you send it: the gallery’s maintainers decide whether everyone gets them.')}</p>
              {full.projectFiles.map((file) => {
                const path = `projects/${full.project!.name}/${file.path}`;
                return <OfferFile key={path} path={path} content={file.content} problems={full.problems.filter((p) => p.file === path)} />;
              })}
            </section>
          )}
        </>
      )}
    </div>
  );
}
