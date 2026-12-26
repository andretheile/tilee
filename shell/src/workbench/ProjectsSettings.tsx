// Projects in the settings: what the workspace runs, a repository at a commit or packages from PyPI named by a lock, each with
// its settings; and what the builder asks to add or change.

import { useEffect, useRef } from 'react';
import { useAction } from '../action.ts';
import { t } from '../i18n/index.ts';
import { Hosts, MainPackage, PackagesList } from '../parts/ProjectParts.tsx';
import { useLoaded, type Project } from '../server/index.ts';
import { LicenceLine, projectName, ProjectRequestCard, purposeWords, readWith } from './ProjectRequest.tsx';
import { answerProject, projects, removeProject } from './projects.ts';
import { ProjectSettingsForm } from './ProjectSettingsForm.tsx';
import { SettingProposals } from './SettingProposals.tsx';
import { useSurroundings } from './surroundings.ts';

const STATE: Record<Project['state'], () => string> = {
  ready: () => t('ready'),
  fetching: () => t('being fetched'),
  building: () => t('its environment is being built'),
  failed: () => t('not working'),
  missing: () => t('not there yet'),
};

/**
 * `project`: the card to show first, from a tile's menu ("Settings of the project"): its part "Settings" comes into view and
 * takes the focus once the list is there.
 */
export function ProjectsSettings({ project }: { project: string | null }) {
  const { value } = useLoaded(projects);
  const { noBuilder } = useSurroundings();
  const { busy, error, run } = useAction();
  const ref = useRef<HTMLDivElement>(null);
  const shown = useRef<string | null>(null);
  const listed = project !== null && Boolean(value?.projects.some(({ name }) => name === project));
  useEffect(() => {
    if (!project || !listed || shown.current === project) return;
    shown.current = project;
    const heading = ref.current?.querySelector<HTMLElement>(`[data-project="${CSS.escape(project)}"] .project-settings-title`);
    heading?.scrollIntoView({ block: 'start' });
    heading?.focus({ preventScroll: true });
  }, [project, listed]);
  const requests = value?.requests ?? [];
  const waits = ({ status }: (typeof requests)[number]) => status === 'pending' || status === 'applying';
  const open = requests.filter(waits);
  const answered = requests.filter((request) => !waits(request)).slice(0, 5);
  return (
    <div className="settings-body projects-settings" ref={ref}>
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
              <ProjectRequestCard key={r.id} r={r} busy={busy === r.id} onAnswer={(yes) => void run(() => answerProject(r.id, yes), r.id)} />
            ))}
          </div>
        </section>
      )}
      <section className="settings-section">
        <h3 className="settings-heading">{t('Projects')}</h3>
        {!value || value.projects.length === 0 ? (
          <p className="field-hint">
            {noBuilder ? t('No project yet. The builder adds projects, and it is switched off for your account.') : t('No project yet. Ask the builder in the chat, naming the repository’s address or the package’s page on PyPI.')}
          </p>
        ) : (
          <ul className="project-list">
            {value.projects.map((one) => (
              <ProjectItem key={one.name} project={one} busy={busy === one.name} onRemove={() => void run(() => removeProject(one.name), one.name)} />
            ))}
          </ul>
        )}
      </section>
      {answered.length > 0 && (
        <section className="settings-section">
          <h3 className="settings-heading">{t('Answered')}</h3>
          <div className="project-update-list">
            {answered.map((r) => (
              <ProjectRequestCard key={r.id} r={r} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function ProjectItem({ project, busy, onRemove }: { project: Project; busy: boolean; onRemove: () => void }) {
  const name = projectName(project);
  return (
    <li className="project-item" data-project={project.name}>
      <div className="project-item-head">
        <strong>{name}</strong> {project.state !== 'ready' && <span className="badge">{STATE[project.state]()}</span>}
      </div>
      {project.source === 'packages' ? (
        <>
          <MainPackage p={project} />
          <p className="field-hint">{t('Packages from PyPI, each checked against its hash: {n} in all', { n: String(project.packages.length) })}</p>
          {project.message && <p className="form-error">{project.message}</p>}
          <PackagesList packages={project.packages} />
        </>
      ) : (
        <>
          <p className="field-hint">{t('Repository: {url}', { url: project.url })}</p>
          <p className="field-hint">{t('Version {commit}', { commit: project.commit })}</p>
          {project.message && <p className="form-error">{project.message}</p>}
          <LicenceLine licence={project.licence} />
        </>
      )}
      <Hosts hosts={project.hosts} />
      {project.source === 'repository' && project.fetchSecret && <p className="field-hint">{readWith(project.fetchSecret)}</p>}
      {project.purpose && <p className="field-hint">{purposeWords(project.source === 'packages' ? project.offered : null, project.purpose)}</p>}
      <section className="project-settings" aria-label={t('Settings of {name}', { name })} data-testid="project-settings">
        <h4 className="project-settings-title" tabIndex={-1}>
          {t('Settings')}
        </h4>
        <SettingProposals proposals={project.settings.proposals} />
        <ProjectSettingsForm project={project.name} summary={project.settings} place="card" />
      </section>
      <div className="project-actions">
        <button
          type="button"
          className="button button-small"
          disabled={busy}
          onClick={() => window.confirm(t('Remove the project {name}? Its folder is emptied; its tiles stop working until it is added again.', { name })) && onRemove()}
        >
          {t('Remove')}
        </button>
      </div>
    </li>
  );
}
