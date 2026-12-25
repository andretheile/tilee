// How each kind of request is answered, and what it is to a workspace that gets ready to sleep. The
// table below is what held before the kinds stood in one place (three sets and a switch); a kind that
// changes here changes what keeps a workspace awake, or what the hub waits for.

import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DirectTrigger, TriggerRequest } from '../../shell/src/shared/triggers.ts';
import { Git } from '../src/git.ts';
import { HubClient } from '../src/hub.ts';
import { createLauncher } from '../src/process.ts';
import { Runner } from '../src/runner.ts';
import { kindOf } from '../src/trigger-kinds.ts';
import { cleanupTmp, gitEnv, memoryLogger, tmpDir } from './helpers.ts';

/** Everything the hub sends a workspace; `tiles` goes to a connector only. */
type Kind = Exclude<(TriggerRequest | DirectTrigger)['type'], 'tiles'>;

const KINDS: Record<Kind, [answered: 'result' | 'own', counts: 'work' | 'setting' | 'look']> = {
  restore: ['result', 'work'],
  'board-edit': ['result', 'work'],
  refresh: ['result', 'work'],
  sync: ['result', 'work'],
  sleep: ['result', 'look'],
  'agent-run': ['result', 'work'],
  'run-cancel': ['result', 'work'],
  'agent-check': ['result', 'work'],
  'login-start': ['result', 'work'],
  'login-code': ['result', 'work'],
  'login-cancel': ['result', 'work'],
  logout: ['result', 'work'],
  'access-set': ['result', 'setting'],
  pause: ['result', 'setting'],
  resume: ['result', 'setting'],
  'secret-set': ['result', 'work'],
  'secret-delete': ['result', 'work'],
  'mail-set': ['result', 'work'],
  'mail-test': ['result', 'work'],
  'mail-delete': ['result', 'work'],
  'connect-start': ['result', 'work'],
  'connect-code': ['result', 'work'],
  'connect-cancel': ['result', 'work'],
  'db-query': ['own', 'look'],
  'db-info': ['own', 'look'],
  'job-start': ['own', 'work'],
  'job-stop': ['own', 'work'],
  'library-take': ['result', 'work'],
  'memory-tile': ['result', 'work'],
  'script-write': ['result', 'work'],
  'script-read': ['result', 'look'],
  'library-update-check': ['result', 'work'],
  'library-update': ['result', 'work'],
  'playbook-set': ['result', 'work'],
  publish: ['own', 'work'],
  'project-apply': ['own', 'work'],
  'project-remove': ['own', 'work'],
  'project-settings': ['own', 'setting'],
  export: ['own', 'look'],
  intake: ['own', 'work'],
  'notes-list': ['own', 'look'],
  'notes-page': ['own', 'look'],
  'notes-entries': ['own', 'look'],
  'notes-change': ['own', 'work'],
  'db-assistant-grants': ['own', 'setting'],
  'db-assistant-table': ['own', 'look'],
  'kept-list': ['own', 'look'],
  'kept-remove': ['own', 'work'],
  'kept-verify': ['result', 'work'],
};

afterEach(cleanupTmp);

/** A runner that was made and not started. */
function kinds() {
  const dir = tmpDir('ws-');
  const env = gitEnv(tmpDir('home-'));
  return new Runner({ dir: path.join(dir, 'ws'), git: new Git(dir, env), hub: new HubClient('http://hub.invalid', 'x'), log: memoryLogger(), launch: createLauncher(env) }).kinds;
}

describe('the kinds of requests', () => {
  it('are each answered in one way, and count for the sleep as they always did', () => {
    const now = Object.fromEntries(Object.entries(kinds()).map(([kind, { answered, counts }]) => [kind, [answered, counts]]));
    expect(now).toEqual(KINDS);
  });

  it('one the runner does not know is work that is refused, also by a name every object has', async () => {
    for (const type of ['dance', 'constructor', '__proto__', undefined]) {
      const kind = kindOf(kinds(), type);
      expect(kind).toMatchObject({ answered: 'result', counts: 'work' });
      expect(await kind.run({ id: 'x', type } as never, 0)).toEqual({ ok: false, message: `unknown trigger type "${String(type)}"` });
    }
  });
});
