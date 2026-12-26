// The projects that the person's workspace runs, what the builder asks to add or change, and their settings.

import { useEffect } from 'react';
import { ask, kept, useKept, type Project, type ProjectSettings, type ProjectSettingsSummary, type ProjectSettingValues } from '../server/index.ts';

export const projects = kept('GET /api/projects');

/** Has the projects loaded where they are not yet: they stay current from then on. */
export const loadProjects = (): void => void (projects.get().value === null && projects.load());

/** The project a tile names; undefined while it is not known, null when the workspace has none of that name. */
export function useProject(name: string | undefined): Project | null | undefined {
  const { value } = useKept(projects);
  useEffect(() => {
    if (name) loadProjects();
  }, [name]);
  if (!name || !value) return undefined;
  return value.projects.find((project) => project.name === name) ?? null;
}

/** The person's yes to a project's request, or their no. */
export async function answerProject(request: string, yes: boolean): Promise<void> {
  await ask(yes ? 'POST /api/projects/requests/{request}/approve' : 'POST /api/projects/requests/{request}/decline', { request });
  await projects.load();
}

export async function removeProject(project: string): Promise<void> {
  await ask('DELETE /api/projects/{project}', { project });
  await projects.load();
}

/** Whether a project has settings the person can set (the tile's menu offers them then). */
export const hasSettings = (summary: ProjectSettingsSummary): boolean => summary.state === 'declared' && summary.count > 0;

/** A project's settings, with each value and where it comes from. */
export const loadProjectSettings = (project: string): Promise<ProjectSettings> => ask('GET /api/projects/{project}/settings', { project });

/**
 * The person's values for a project's settings, all or none: the hub answers with the settings as they are now, or refuses
 * with a sentence under each value that does not fit (`fields` of the error's details).
 */
export const saveProjectSettings = (project: string, values: ProjectSettingValues['values']): Promise<ProjectSettings> =>
  ask('PUT /api/projects/{project}/settings', { project, body: { values } });

/** The person sets what a run proposed for a project's setting, which the hub checks again, or puts it away. */
export async function answerSetting(project: string, proposal: string, yes: boolean): Promise<void> {
  const it = { project, proposal };
  try {
    await (yes ? ask('POST /api/projects/{project}/settings/proposals/{proposal}/set', it) : ask('DELETE /api/projects/{project}/settings/proposals/{proposal}', it));
  } finally {
    // Set, or refused and gone: the list says which proposals still wait.
    await projects.load();
  }
}
