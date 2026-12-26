// One proposal, for the administrator who decides it: a tile's preview where every preview runs, or a look drawn and its
// colours (ProposedLook.tsx), and the files that go, file by file, as the person saw them, with "Send to the gallery" and "Decline" (with an optional sentence for the person) while it waits,
// and the link and "Merge" once it is sent.

import { useState } from 'react';
import { BackIcon, SpinnerIcon } from '../components/icons.tsx';
import { PreviewFrame } from '../components/Preview.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { fullTime } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { useAnswer } from '../parts/use-answer.ts';
import { HubError } from '../request.ts';
import type { AdminProposal, AdminProposalFull } from '../server/index.ts';
import { hostFailure } from '../words/gallery-host.ts';
import { useLibraryNews } from './news.ts';
import { OfferFile } from './OfferFile.tsx';
import { adminProposal, decide, decisionError, type Decision } from './proposals.ts';
import { Failed } from './Stage.tsx';
import { ProposedLook } from './ProposedLook.tsx';
import { useSurroundings } from './surroundings.ts';
import { proposalStateText } from './words.ts';

/** The bound of the administrator's sentence when declining (PROPOSAL_LIMITS.reason). */
const REASON_MAX = 300;

export function ProposalOpened({ id, onBack, onChanged }: { id: string; onBack: () => void; onChanged: () => void }) {
  const { tokens } = useSurroundings();
  const { value, error, again } = useAnswer(() => adminProposal(id), [id, useLibraryNews()]);
  /** What the last decision made of it, until it is loaded again. */
  const [after, setAfter] = useState<{ of: AdminProposalFull; now: AdminProposal } | null>(null);
  const full = value && after?.of === value ? { ...value, ...after.now } : value;
  return (
    <div className="settings-body proposal-opened" data-testid="proposal-opened">
      <button type="button" className="button button-small" onClick={onBack}>
        <BackIcon size={12} /> {t('All proposals')}
      </button>
      {!full ? (
        error ? <p className="share-hint">{decisionError(error)}</p> : <LoadingRows />
      ) : (
        <>
          <section className="settings-section">
            <Standing full={full} />
            <Decide full={full} loadError={error} onChanged={(now) => {
              if (now) setAfter({ of: value!, now });
              onChanged();
            }} />
          </section>
          {full.preview && (
            <section className="settings-section">
              <h3 className="settings-heading">{t('Preview')}</h3>
              <div className="tile gallery-preview proposal-preview" data-live="">
                <PreviewFrame key={full.id} url={full.preview} name={full.name} example={full.example} title={full.title} tokens={tokens} onStale={again} tryIn={null} />
              </div>
            </section>
          )}
          {full.look && <ProposedLook proposed={full.look} />}
          <Files full={full} />
        </>
      )}
    </div>
  );
}

/** Where it is in the gallery: a tile has a folder there, a look one file. */
const pathOf = ({ of, name }: Pick<AdminProposalFull, 'of' | 'name'>): string => (of === 'look' ? `looks/${name}.json` : `tiles/${name}/`);

/** What it is, where it stands, and what goes with it. */
function Standing({ full }: { full: AdminProposalFull }) {
  const { title, version, handle, state, replaces, checkFailedAt, reason, failure, link } = full;
  const path = pathOf(full);
  const when = fullTime(full.madeAt);
  return (
    <>
      <h3 className="settings-heading">{title}</h3>
      <p className="field-hint">
        {handle ? t('{path}, version {version}, proposed by {handle} {when}.', { path, version, handle, when }) : t('{path}, version {version}, proposed by an account deleted since, {when}.', { path, version, when })}
      </p>
      <p role="status" data-testid="proposal-state" data-state={state}>
        {proposalStateText(state, true)}
        {replaces !== null && ` ${t('It replaces version {version} at the gallery.', { version: replaces })}`}
      </p>
      {full.project && (
        <p className="field-hint" data-testid="proposal-project">
          {projectSentence(full.project)}
        </p>
      )}
      {checkFailedAt && <p className="field-hint">{t('The gallery has not answered since {when}; this is what it said before.', { when: fullTime(checkFailedAt) })}</p>}
      {state === 'declined' && reason && <p className="field-hint">{t('Your sentence: “{reason}”', { reason })}</p>}
      {failure && state === 'waiting' && (
        <p className="dialog-notice" role="alert" data-testid="proposal-failure">
          {hostFailure(failure)}
        </p>
      )}
      {link && (
        <p>
          <a href={link} target="_blank" rel="noopener noreferrer" data-testid="proposal-link">
            {/* i18n-ignore: an address */}
            {link}
          </a>
        </p>
      )}
    </>
  );
}

function projectSentence({ kind, name, from, to }: NonNullable<AdminProposalFull['project']>): string {
  switch (kind) {
    case 'there':
      return t('It runs the project {name}, which the gallery has as it is: only the tile goes.', { name });
    case 'new':
      return t('It runs the project {name}, which the gallery does not have: projects/{name}/ goes with it, version {version}.', { name, version: to });
    case 'changed':
      return t('It runs the project {name}, which the gallery has at another lock or with other hosts: projects/{name}/ goes with it as version {version}, replacing version {from}, for every tile that names it.', { name, version: to, from: from ?? 0 });
  }
}

/** What the administrator can do with it now. `onChanged`: it is another one, or the hub refused; with what it is now, if the hub said. */
function Decide({ full: { id, state }, loadError, onChanged }: { full: AdminProposalFull; loadError: unknown; onChanged: (now: AdminProposal | null) => void }) {
  const [busy, setBusy] = useState<Decision | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const [declining, setDeclining] = useState(false);
  const act = async (decision: Decision, reason = '') => {
    setBusy(decision);
    setFailed(null);
    let now: AdminProposal | null = null;
    try {
      now = await decide(id, decision, reason);
      setDeclining(false);
    } catch (failure) {
      setFailed(failure);
      if (failure instanceof HubError) now = (failure.details.proposal as AdminProposal | undefined) ?? null;
    }
    setBusy(null);
    onChanged(now);
  };
  const button = (decision: Decision, label: string) => (
    <button type="button" className="button button-primary" disabled={busy !== null} onClick={() => void act(decision)}>
      {busy === decision && <SpinnerIcon size={13} />}
      {label}
    </button>
  );
  const error = failed ?? loadError;
  return (
    <>
      <Failed>{error ? decisionError(error) : null}</Failed>
      <div className="proposal-actions">
        {state === 'waiting' && !declining && (
          <>
            {button('send', t('Send to the gallery'))}
            <button type="button" className="button" disabled={busy !== null} onClick={() => setDeclining(true)}>
              {t('Decline')}
            </button>
          </>
        )}
        {state === 'sent' && button('merge', t('Merge'))}
      </div>
      {declining && state === 'waiting' && <DeclineForm busy={busy} onDecline={(reason) => void act('decline', reason)} onCancel={() => setDeclining(false)} />}
    </>
  );
}

function DeclineForm({ busy, onDecline, onCancel }: { busy: Decision | null; onDecline: (reason: string) => void; onCancel: () => void }) {
  const [reason, setReason] = useState('');
  return (
    <form
      className="field proposal-decline"
      onSubmit={(event) => {
        event.preventDefault();
        onDecline(reason.trim());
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
        <button type="button" className="button" disabled={busy !== null} onClick={onCancel}>
          {t('Cancel')}
        </button>
      </div>
    </form>
  );
}

function Files({ full: { of, name, files, project, projectFiles, problems } }: { full: AdminProposalFull }) {
  if (of === 'look') {
    return (
      <section className="settings-section">
        <h3 className="settings-heading">{t('The file that goes')}</h3>
        {files.map(({ path, content }) => (
          <OfferFile key={path} file={{ path: `looks/${path}`, content }} problems={problems} />
        ))}
      </section>
    );
  }
  return (
    <>
      {files.length > 0 && (
        <section className="settings-section">
          <h3 className="settings-heading">{t('Every file of {name}/', { name })}</h3>
          {files.map((file) => (
            <OfferFile key={file.path} file={file} problems={problems} />
          ))}
        </section>
      )}
      {project && projectFiles.length > 0 && (
        <section className="settings-section" data-testid="proposal-project-files">
          <h3 className="settings-heading">{t('Every file of projects/{name}/', { name: project.name })}</h3>
          <p className="field-hint">{t('Its packages come from PyPI at exactly these versions and hashes, and it may reach only these hosts. Look at the package and the hosts before you send it: the gallery’s maintainers decide whether everyone gets them.')}</p>
          {projectFiles.map(({ path, content }) => (
            <OfferFile key={path} file={{ path: `projects/${project.name}/${path}`, content }} problems={problems} />
          ))}
        </section>
      )}
    </>
  );
}
