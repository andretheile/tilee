// What tests put into an account's records, or change there, past the parts of the hub that do it.

import { AccountFiles } from '../src/account-files.ts';
import { AccountRecords, type Kind, type Records } from '../src/account-records.ts';
import type { JobRecord } from '../src/jobs.ts';
import type { PackagesProject, PackagesRequest, RepositoryProject } from '../src/projects.ts';
import type { RoutineRecord } from '../src/routines.ts';
import { idFor } from './helpers.ts';

/** A routine the user made and allowed, as it is kept, with what the test says of it. */
export function aRoutine(fields: Partial<RoutineRecord> & Pick<RoutineRecord, 'id'>): RoutineRecord {
  return {
    title: 'Routine',
    prompt: 'p',
    schedule: { kind: 'daily', times: ['07:00'] },
    enabled: true,
    quiet: false,
    nextRun: null,
    lastRun: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    widget: null,
    writes: [],
    wantsWrites: [],
    orphaned: false,
    approved: true,
    proposedRun: null,
    allowed: null,
    internet: null,
    onEvent: false,
    wantsOnEvent: false,
    maxEventRuns: 6,
    recentRuns: [],
    waitingSince: null,
    tell: [],
    wantsTell: [],
    arranges: false,
    tidies: false,
    ...fields,
  };
}

const agreed = { hosts: [], purpose: 'Counts', agreedAt: '2026-12-01T00:00:00.000Z', state: 'ready', env: null, message: null } as const;

/** A project of packages the person agreed to, as it is kept, with what the test says of it. */
export function aProject(fields: Partial<PackagesProject> & Pick<PackagesProject, 'name'>): PackagesProject {
  return { ...agreed, hosts: [], source: 'packages', package: 'tool', lock: `tool==1.0.0 --hash=sha256:${'a'.repeat(64)}\n`, lockSha256: 'b'.repeat(64), offered: null, stateLock: null, contract: null, ...fields };
}

/** A project from a repository the person agreed to, as it is kept, with what the test says of it. */
export function aRepositoryProject(fields: Partial<RepositoryProject> & Pick<RepositoryProject, 'name'>): RepositoryProject {
  return { ...agreed, hosts: [], source: 'repository', url: 'https://githost.test/a/b.git', commit: '1'.repeat(40), fetchSecret: null, licence: null, committedAt: null, stateCommit: null, ...fields };
}

/** A runner's request about packages that waits for the person, as it is kept, with what the test says of it. */
export function aProjectRequest(fields: Partial<PackagesRequest> & Pick<PackagesRequest, 'id' | 'name'>): PackagesRequest {
  return {
    ...{ kind: 'add', source: 'packages', package: 'tool', version: '1.0.0', packages: [{ name: 'tool', version: '1.0.0' }], hosts: [], purpose: 'Counts' },
    ...{ lock: `tool==1.0.0 --hash=sha256:${'a'.repeat(64)}\n`, lockSha256: 'b'.repeat(64), fromLockSha256: null, status: 'pending', message: null, requestedAt: new Date().toISOString(), answeredAt: null },
    ...fields,
  };
}

/** A run of the job `sync` of the tile `todo` that goes, as it is kept, with what the test says of it. */
export function aJob(fields: Partial<JobRecord> & Pick<JobRecord, 'id'>): JobRecord {
  return { widget: 'todo', job: 'sync', state: 'running', progress: null, note: null, message: null, startedAt: new Date().toISOString(), endedAt: null, stopping: false, input: null, code: null, putAway: false, limitMs: 60_000, ...fields };
}

export async function putRecords<T>(own: Records, kind: Kind<T>, ...records: T[]): Promise<void> {
  for (const record of records) own.put(kind, record);
  await own.saved();
}

/** Changes the record of that id as `changes` says. */
export async function patchRecord<T>(own: Records, kind: Kind<T>, id: string, changes: Partial<T>): Promise<void> {
  const record = own.get(kind, id);
  if (!record) throw new Error(`there is no ${kind.name} ${id}`);
  await putRecords(own, kind, { ...record, ...changes });
}

/** The records of the account with that handle in a data folder that no hub of this test has open. */
export async function recordsIn<T>(dataDir: string, handle: string, look: (own: Records) => T | Promise<T>): Promise<T> {
  const files = new AccountFiles(dataDir);
  try {
    return await look(await new AccountRecords(files).of(idFor(handle)));
  } finally {
    await files.close();
  }
}

export async function removeRecord<T>(own: Records, kind: Kind<T>, id: string): Promise<void> {
  own.delete(kind, id);
  await own.saved();
}
