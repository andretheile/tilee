// What the builder asks to add or change among the projects, which waits for the person's yes. The card tells the truth: the
// address, the full commits, the real number of commits between them and their subjects as the runner fetched them, the files
// and the lock file's change (or that it is cut and where the rest is), the hosts it will reach, and the key that reads it
// with the one host it goes to. Of packages: the main package and its version, every package of the lock and what an update
// changes, as the hub read them from the lock itself. Everything from the runner is shown as text.

import { useEffect, useState } from 'react';
import { t } from '../i18n/index.ts';
import { FromPyPI, Hosts, MainPackage, PackagesList, Reach } from '../parts/ProjectParts.tsx';
import type { Licence, Project, ProjectRequest } from '../server/index.ts';
import { projectTitle } from '../shared/index.ts';

type RepositoryRequest = Extract<ProjectRequest, { source: 'repository' }>;
type PackagesRequest = Extract<ProjectRequest, { source: 'packages' }>;

/** A project or a request about one as a person reads it: by its main package, a repository by its name. */
export const projectName = (of: Project | ProjectRequest): string => projectTitle(of.name, of.source === 'packages' ? of.package : null);

/** What a project is for, and in whose words: those of whoever offers the tile whose take set it up, else the builder's. */
export const purposeWords = (offered: { by: string | null } | null | undefined, purpose: string): string =>
  !offered
    ? t('What the builder says it is for: {purpose}', { purpose })
    : offered.by === null
      ? t('What it is for, as its tile was offered: {purpose}', { purpose })
      : t('What {name} says it is for: {purpose}', { name: offered.by, purpose });

/** The key that reads a repository, and the one host it goes to. */
export const readWith = ({ name, host }: { name: string; host: string }): string => t('Read with your key {name}, which goes to {host} only.', { name, host });

const mb = (bytes: number) => (bytes / 1048576).toFixed(bytes < 10 * 1048576 ? 1 : 0);

export function LicenceLine({ licence }: { licence: Licence | null | undefined }) {
  if (!licence || (!licence.line && !licence.spdx)) return <p className="field-hint">{t('Licence: the repository states none.')}</p>;
  const what = [licence.spdx, licence.line].filter(Boolean).join(', ');
  return <p className="field-hint">{licence.file ? t('Licence, as the repository states it: {what} ({file})', { what, file: licence.file }) : t('Licence, as the repository states it: {what}', { what })}</p>;
}

function History({ r }: { r: RepositoryRequest }) {
  if (r.fromCommit === r.commit) return <p className="field-hint">{t('The version stays as it is; only the hosts change.')}</p>;
  if (r.history === 'rewritten') return <p className="form-error">{t('The new version doesn’t continue the current one: the repository’s history was rewritten (a force-push) or the repository was replaced.')}</p>;
  if (r.history === 'gone') return <p className="form-error">{t('The current version is no longer in the repository: its history was rewritten or the repository was replaced.')}</p>;
  if (r.history === 'unknown') return <p className="form-error">{t('More than 1,000 changes lie between them, or the history was rewritten: they weren’t counted.')}</p>;
  const subjects = r.subjects ?? [];
  return (
    <details className="project-subjects">
      <summary>{r.commits === 1 ? t('1 change between them') : t('{n} changes between them', { n: String(r.commits ?? 0) })}</summary>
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

function PackageChanges({ r }: { r: PackagesRequest }) {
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
function OfRepository({ r }: { r: RepositoryRequest }) {
  return (
    <>
      <p className="field-hint">{t('Repository: {url}', { url: r.url })}</p>
      {r.kind === 'add' ? (
        <p className="field-hint">
          {t('Version {commit}', { commit: r.commit })}
          {r.how && r.how !== 'commit' ? ` (${r.how})` : ''}
          {r.committedAt ? `, ${t('made {when}', { when: r.committedAt })}` : ''}
        </p>
      ) : (
        <p className="field-hint">
          {t('From version {from}', { from: r.fromCommit ?? '' })}
          <br />
          {t('to version {to}', { to: r.commit })}
          {r.how && r.how !== 'commit' ? ` (${r.how})` : ''}
          {r.committedAt ? `, ${t('made {when}', { when: r.committedAt })}` : ''}
        </p>
      )}
      {r.kind === 'update' && <History r={r} />}
      {r.kind === 'add' && r.fetchSecret === null && <LicenceLine licence={r.licence} />}
      {r.kind === 'add' && r.fetchSecret && <p className="field-hint">{t('It is fetched only after you allow it, with your key. What it holds and its licence appear here after that.')}</p>}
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
              {t('Cut at 64 KB of {kb} KB. Ask the builder to show you the whole change.', {
                kb: String(Math.ceil((r.lockDiffBytes ?? 0) / 1024)),
              })}
            </p>
          )}
        </details>
      )}
      {r.kind === 'update' && r.fromCommit !== r.commit && !r.lockDiff && <p className="field-hint">{t('What will be installed doesn’t change.')}</p>}
    </>
  );
}

/** What a request about packages shows: what the hub read from the lock itself. */
function OfPackages({ r }: { r: PackagesRequest }) {
  return (
    <>
      <MainPackage p={r} />
      {r.kind === 'add' ? <FromPyPI count={r.packages.length} /> : <PackageChanges r={r} />}
      <PackagesList packages={r.packages} />
      {r.kind === 'update' && r.lockSha256 !== r.fromLockSha256 && (
        <p className="field-hint">{t('Until you allow it, you keep the packages you have. You also keep them if the new ones can’t be installed.')}</p>
      )}
    </>
  );
}

/** A card that appears (or takes another's place) cannot be answered in the same moment. */
const SETTLE_MS = 1500;

/** `onAnswer`: the person's yes or no; none for a request that is answered. */
export function ProjectRequestCard({ r, busy = false, onAnswer }: { r: ProjectRequest; busy?: boolean; onAnswer?: (yes: boolean) => void }) {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    setSettled(false);
    const timer = setTimeout(() => setSettled(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [r.id]);
  const name = projectName(r);
  const waits = r.status === 'pending';
  return (
    <div className="project-update-card" data-status={r.status} data-replaced={r.replaced && waits ? '' : undefined}>
      <div className="project-update-header">
        <strong>{r.kind === 'add' ? t('Add the project {name}', { name }) : t('Change the project {name}', { name })}</strong>
      </div>
      {r.replaced && waits && <p className="form-error">{t('This request took the place of one that waited before: read it again before you answer.')}</p>}
      {r.source === 'packages' ? <OfPackages r={r} /> : <OfRepository r={r} />}
      {r.kind === 'add' && <Reach />}
      <Hosts hosts={r.hosts} before={r.kind === 'update' ? r.currentHosts : undefined} />
      {r.source === 'repository' && r.fetchSecret && <p className="field-hint">{readWith(r.fetchSecret)}</p>}
      {r.source === 'packages' && r.take && <p className="field-hint">{t('You agreed to it when you took “{title}” from the gallery.', { title: r.take.title })}</p>}
      {r.purpose && <p className="field-hint">{purposeWords(r.source === 'packages' ? r.take : null, r.purpose)}</p>}
      {waits && (
        <div className="project-actions">
          <button type="button" className="button button-primary button-small" disabled={busy || !settled} onClick={() => onAnswer?.(true)}>
            {r.kind === 'add' ? t('Add it') : t('Change it')}
          </button>
          <button type="button" className="button button-small" disabled={busy || !settled} onClick={() => onAnswer?.(false)}>
            {t('Decline')}
          </button>
        </div>
      )}
      <Became r={r} />
    </div>
  );
}

/** What became of a request that waits no longer. */
function Became({ r: { status, message } }: { r: ProjectRequest }) {
  switch (status) {
    case 'pending':
      return null;
    case 'applying':
      return <p className="field-hint">{t('Being carried out…')}</p>;
    case 'applied':
      return <p className="field-hint">{t('Done.')}</p>;
    case 'declined':
      return <p className="field-hint">{message ?? t('Declined.')}</p>;
    case 'expired':
      return <p className="field-hint">{t('Nobody answered it within a week.')}</p>;
    case 'failed':
      return <p className="form-error">{message ? t('It failed: {why}', { why: message }) : t('It failed.')}</p>;
  }
}
