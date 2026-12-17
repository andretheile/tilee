// Projects: what the workspace runs, a repository at a commit or packages from PyPI named by a
// lock, and what the builder asks to add or change, which waits for the person's yes here.
//
// The page tells the truth: the address, the full commits, the real number of commits
// between them and their subjects as the runner fetched them, the files and the lock file's change
// (or that it is cut and where the rest is), the hosts it will reach, and the secret that reads it
// with the one host it goes to. Of packages: the main package and its version, every package of the
// lock and what an update changes, as the hub read them from the lock itself. Everything from the
// runner is shown as text.

import { useEffect, useRef, useState } from 'react';
import { projectTitle, type ProjectLicence, type PackagesRequestView, type ProjectRequestView, type ProjectView, type RepositoryRequestView } from '@tilee/hub/shared';
import { errorSentence, type BoardClient, type ClientState } from '../client.ts';
import { t } from '../i18n/index.ts';
import { FromPyPI, Hosts, MainPackage, PackagesList, Reach } from './ProjectParts.tsx';
import { ProjectSettingsForm, SettingProposals } from './ProjectSettings.tsx';

/** A project or a request about one as a person reads it: by its main package, a repository by its name. */
const titleOf = (p: ProjectView | ProjectRequestView) => projectTitle(p.name, p.source === 'packages' ? p.package : null);

const mb = (bytes: number) => (bytes / 1048576).toFixed(bytes < 10 * 1048576 ? 1 : 0);

function Licence({ licence }: { licence: ProjectLicence | null | undefined }) {
  if (!licence || (!licence.line && !licence.spdx)) return <p className="field-hint">{t('Licence: the repository states none.')}</p>;
  const what = [licence.spdx, licence.line].filter(Boolean).join(' · ');
  return <p className="field-hint">{licence.file ? t('Licence, as the repository states it: {what} ({file})', { what, file: licence.file }) : t('Licence, as the repository states it: {what}', { what })}</p>;
}

function History({ r }: { r: RepositoryRequestView }) {
  if (r.fromCommit === r.commit) return <p className="field-hint">{t('The commit stays as it is; only the hosts change.')}</p>;
  if (r.history === 'rewritten') return <p className="form-error">{t('The new commit does not continue the current one: the repository’s history was rewritten (a force-push) or the repository was replaced.')}</p>;
  if (r.history === 'gone') return <p className="form-error">{t('The current commit is no longer in the repository: its history was rewritten or the repository was replaced.')}</p>;
  if (r.history === 'unknown') return <p className="form-error">{t('More than 1,000 commits lie between them, or the history was rewritten: they were not counted.')}</p>;
  const subjects = r.subjects ?? [];
  return (
    <details className="project-subjects">
      <summary>{r.commits === 1 ? t('1 commit between them') : t('{n} commits between them', { n: String(r.commits ?? 0) })}</summary>
      <ul>
        {subjects.map((s) => (
          <li key={s.commit}>
            <code>{s.commit.slice(0, 12)}</code> {s.subject}
          </li>
        ))}
      </ul>
      {(r.subjectsMore ?? 0) > 0 && <p className="field-hint">{t('and {n} more', { n: String(r.subjectsMore) })}</p>}
    </details>
  );
}

/** A card that appears (or takes another's place) cannot be answered in the same moment. */
const SETTLE_MS = 1500;

function PackageChangesView({ r }: { r: PackagesRequestView }) {
  if (r.lockSha256 === r.fromLockSha256) return <p className="field-hint">{t('The packages stay as they are; only the hosts change.')}</p>;
  const c = r.changes ?? { added: [], removed: [], changed: [] };
  return (
    <details className="project-lock-diff" open>
      <summary>{t('What changes in what will be installed')}</summary>
      <ul className="project-files">
        {c.changed.map((p) => (
          <li key={`c-${p.name}`}>{t('{name} from {from} to {to}', { name: p.name, from: p.from, to: p.to })}</li>
        ))}
        {c.added.map((p) => (
          <li key={`a-${p.name}`}>{t('{name} {version}, new', { name: p.name, version: p.version })}</li>
        ))}
        {c.removed.map((p) => (
          <li key={`r-${p.name}`}>{t('{name} {version}, no longer', { name: p.name, version: p.version })}</li>
        ))}
        {c.changed.length + c.added.length + c.removed.length === 0 && <li>{t('The same packages at the same versions, from other files.')}</li>}
      </ul>
    </details>
  );
}

/** What a request about a repository shows: what the runner fetched and checked. */
function RepositoryRequest({ r }: { r: RepositoryRequestView }) {
  return (
    <>
      <p className="field-hint">{t('Repository: {url}', { url: r.url })}</p>
      {r.kind === 'add' ? (
        <p className="field-hint">
          {t('At commit {commit}', { commit: r.commit })}
          {r.how && r.how !== 'commit' ? ` (${r.how})` : ''}
          {r.committedAt ? ` · ${t('made {when}', { when: r.committedAt })}` : ''}
        </p>
      ) : (
        <p className="field-hint">
          {t('From commit {from}', { from: r.fromCommit ?? '' })}
          <br />
          {t('to commit {to}', { to: r.commit })}
          {r.how && r.how !== 'commit' ? ` (${r.how})` : ''}
          {r.committedAt ? ` · ${t('made {when}', { when: r.committedAt })}` : ''}
        </p>
      )}
      {r.kind === 'update' && <History r={r} />}
      {r.kind === 'add' && r.fetchSecret === null && <Licence licence={r.licence} />}
      {r.kind === 'add' && r.fetchSecret && <p className="field-hint">{t('It is fetched only after your yes, with your secret: what it holds and its licence are shown once it is there.')}</p>}
      {r.fileCount !== undefined && r.bytes !== undefined && <p className="field-hint">{t('{files} files, {mb} MB', { files: String(r.fileCount), mb: mb(r.bytes) })}</p>}
      {r.locks && r.locks.length > 0 && <p className="field-hint">{t('Its packages come from: {files}', { files: r.locks.join(', ') })}</p>}
      {/* Exact versions without hashes are not exact files. */}
      {r.hashed === false && r.fromCommit !== r.commit && (
        <p className="field-hint project-caution">{t('Its lock file names exact versions without hashes: a package of the same version could be another file than the one its author used.')}</p>
      )}
      {r.changed && r.changed.length > 0 && (
        <details>
          <summary>{t('{n} files changed', { n: String(r.changed.length + (r.changedMore ?? 0)) })}</summary>
          <ul className="project-files">
            {r.changed.map((f) => (
              <li key={f.path}>
                <code>{f.path}</code> {f.added !== null && f.removed !== null ? `+${f.added} −${f.removed}` : t('(not text)')}
              </li>
            ))}
          </ul>
          {(r.changedMore ?? 0) > 0 && <p className="field-hint">{t('and {n} more', { n: String(r.changedMore) })}</p>}
        </details>
      )}
      {r.lockDiff && (
        <details className="project-lock-diff" open>
          <summary>{t('What changes in what will be installed ({files})', { files: (r.lockFiles ?? []).join(', ') })}</summary>
          <pre>{r.lockDiff}</pre>
          {r.lockDiffCut && (
            <p className="field-hint">
              {t('Cut at 64 KB of {kb} KB. The builder shows you the whole change with: bin/board project diff {name} --to {to} -- {files}', {
                kb: String(Math.ceil((r.lockDiffBytes ?? 0) / 1024)),
                name: r.name,
                to: r.commit,
                files: (r.lockFiles ?? []).join(' '),
              })}
            </p>
          )}
        </details>
      )}
      {r.kind === 'update' && r.fromCommit !== r.commit && !r.lockDiff && <p className="field-hint">{t('What will be installed does not change.')}</p>}
    </>
  );
}

/** What a request about packages shows: what the hub read from the lock itself. */
function PackagesRequest({ r }: { r: PackagesRequestView }) {
  return (
    <>
      <MainPackage p={r} />
      {r.kind === 'add' ? <FromPyPI count={r.packages.length} /> : <PackageChangesView r={r} />}
      <PackagesList packages={r.packages} />
      {r.kind === 'update' && r.lockSha256 !== r.fromLockSha256 && (
        <p className="field-hint">{t('Until your yes the packages in use stay; if the new ones cannot be installed, those stay in use.')}</p>
      )}
    </>
  );
}

function RequestCard({ r, busy, onApprove, onDecline }: { r: ProjectRequestView; busy: boolean; onApprove: () => void; onDecline: () => void }) {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    setSettled(false);
    const timer = setTimeout(() => setSettled(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [r.id]);
  return (
    <div className="project-update-card" data-status={r.status} data-replaced={r.replaced && r.status === 'pending' ? '' : undefined}>
      <div className="project-update-header">
        <strong>{r.kind === 'add' ? t('Add the project {name}', { name: titleOf(r) }) : t('Change the project {name}', { name: titleOf(r) })}</strong>
      </div>
      {r.replaced && r.status === 'pending' && <p className="form-error">{t('This request took the place of one that waited before: read it again before you answer.')}</p>}
      {r.source === 'packages' ? <PackagesRequest r={r} /> : <RepositoryRequest r={r} />}
      {r.kind === 'add' && <Reach />}
      <Hosts hosts={r.hosts} before={r.kind === 'update' ? r.currentHosts : undefined} />
      {r.source === 'repository' && r.fetchSecret && <p className="field-hint">{t('Read with your secret {name}, which goes to {host} only.', { name: r.fetchSecret.name, host: r.fetchSecret.host })}</p>}
      {r.source === 'packages' && r.take && <p className="field-hint">{t('You said yes to it when you took “{title}” from the gallery.', { title: r.take.title })}</p>}
      {r.purpose && (
        <p className="field-hint">
          {r.source === 'packages' && r.take ? t('What {name} says it is for: {purpose}', { name: r.take.by, purpose: r.purpose }) : t('What the builder says it is for: {purpose}', { purpose: r.purpose })}
        </p>
      )}
      {r.status === 'pending' && (
        <div className="project-actions">
          <button type="button" className="button button-primary button-small" disabled={busy || !settled} onClick={onApprove}>
            {r.kind === 'add' ? t('Add it') : t('Change it')}
          </button>
          <button type="button" className="button button-small" disabled={busy || !settled} onClick={onDecline}>
            {t('Decline')}
          </button>
        </div>
      )}
      {r.status === 'applying' && <p className="field-hint">{t('Being carried out in your workspace…')}</p>}
      {r.status === 'applied' && <p className="field-hint">{t('Done.')}</p>}
      {r.status === 'declined' && <p className="field-hint">{r.message ?? t('Declined.')}</p>}
      {r.status === 'expired' && <p className="field-hint">{t('Nobody answered it within a week.')}</p>}
      {r.status === 'failed' && <p className="form-error">{r.message ? t('It failed: {why}', { why: r.message }) : t('It failed.')}</p>}
    </div>
  );
}

const STATE: Record<ProjectView['state'], () => string> = {
  ready: () => t('ready'),
  fetching: () => t('being fetched'),
  building: () => t('its environment is being built'),
  failed: () => t('not working'),
  missing: () => t('not in the workspace yet'),
};

/**
 * `project`: the card to show first, from a tile's menu ("Settings of the project"): its part
 * "Settings" comes into view and takes the focus once the list is there.
 */
export function ProjectsSettings({ state, client, project = null }: { state: ClientState; client: BoardClient; project?: string | null }) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const shown = useRef<string | null>(null);

  useEffect(() => {
    void client.loadProjects();
  }, [client]);

  const data = state.projects;
  const listed = Boolean(project && data?.projects.some((p) => p.name === project));
  useEffect(() => {
    if (!project || !listed || shown.current === project) return;
    shown.current = project;
    const heading = ref.current?.querySelector<HTMLElement>(`[data-project="${CSS.escape(project)}"] .project-settings-title`);
    heading?.scrollIntoView({ block: 'start' });
    heading?.focus({ preventScroll: true });
  }, [project, listed]);
  const projects = data?.projects ?? [];
  const requests = data?.requests ?? [];
  const open = requests.filter((r) => r.status === 'pending' || r.status === 'applying');
  const answered = requests.filter((r) => r.status !== 'pending' && r.status !== 'applying').slice(0, 5);

  const act = async (id: string, fn: () => Promise<unknown>) => {
    setBusyId(id);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errorSentence(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="settings-body projects-settings" ref={ref}>
      <p className="field-hint">
        {t('A project is a program your workspace runs, from a repository or as packages from PyPI, such as your own sync or someone’s open-source tool, wrapped in tiles. Each runs as a user of its own and reaches only the hosts listed here. Nothing is added or changed without your yes here; at most {n} projects.', { n: String(data?.slots ?? 4) })}
      </p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {open.length > 0 && (
        <section className="settings-section">
          <h3 className="settings-heading">{t('Waiting for your answer')}</h3>
          <div className="project-update-list">
            {open.map((r) => (
              <RequestCard
                key={r.id}
                r={r}
                busy={busyId === r.id}
                onApprove={() => void act(r.id, () => client.approveProjectRequest(r.id))}
                onDecline={() => void act(r.id, () => client.declineProjectRequest(r.id))}
              />
            ))}
          </div>
        </section>
      )}
      <section className="settings-section">
        <h3 className="settings-heading">{t('Projects')}</h3>
        {projects.length === 0 ? (
          <p className="field-hint">
            {state.noBuilder ? t('No project yet. The builder adds projects, and it is switched off for your account.') : t('No project yet. Ask the builder in the chat, naming the repository’s address or the package’s page on PyPI.')}
          </p>
        ) : (
          <ul className="project-list">
            {projects.map((p) => (
              <li key={p.name} className="project-item" data-project={p.name}>
                <div className="project-item-head">
                  <strong>{titleOf(p)}</strong> <span className="badge">{STATE[p.state]()}</span>
                  {p.env && <span className="badge">{p.env}</span>}
                </div>
                {p.source === 'packages' ? (
                  <>
                    <MainPackage p={p} />
                    <p className="field-hint">{t('Packages from PyPI, each checked against its hash: {n} in all', { n: String(p.packages.length) })}</p>
                    {p.message && <p className="form-error">{p.message}</p>}
                    <PackagesList packages={p.packages} />
                  </>
                ) : (
                  <>
                    <p className="field-hint">{t('Repository: {url}', { url: p.url })}</p>
                    <p className="field-hint">{t('At commit {commit}', { commit: p.commit })}</p>
                    {p.message && <p className="form-error">{p.message}</p>}
                    <Licence licence={p.licence} />
                  </>
                )}
                <Hosts hosts={p.hosts} />
                {p.source === 'repository' && p.fetchSecret && <p className="field-hint">{t('Read with your secret {name}, which goes to {host} only.', { name: p.fetchSecret.name, host: p.fetchSecret.host })}</p>}
                {p.purpose && (
                  <p className="field-hint">
                    {p.source === 'packages' && p.offeredBy !== null ? t('What {name} says it is for: {purpose}', { name: p.offeredBy, purpose: p.purpose }) : t('What the builder says it is for: {purpose}', { purpose: p.purpose })}
                  </p>
                )}
                <section className="project-settings" aria-label={t('Settings of {name}', { name: titleOf(p) })} data-testid="project-settings">
                  <h4 className="project-settings-title" tabIndex={-1}>
                    {t('Settings')}
                  </h4>
                  <SettingProposals proposals={p.settings.proposals} client={client} />
                  <ProjectSettingsForm project={p.name} client={client} summary={p.settings} place="card" handle={state.board?.user ?? ''} />
                </section>
                <div className="project-actions">
                  <button
                    type="button"
                    className="button button-small"
                    disabled={busyId === p.name}
                    onClick={() => {
                      if (window.confirm(t('Remove the project {name}? Its folder in the workspace is emptied; its tiles stop working until it is added again.', { name: titleOf(p) }))) void act(p.name, () => client.removeProject(p.name));
                    }}
                  >
                    {t('Remove')}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      {answered.length > 0 && (
        <section className="settings-section">
          <h3 className="settings-heading">{t('Answered')}</h3>
          <div className="project-update-list">
            {answered.map((r) => (
              <RequestCard key={r.id} r={r} busy onApprove={() => {}} onDecline={() => {}} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
