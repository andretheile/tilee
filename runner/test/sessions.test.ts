// The agents' session ids the runner keeps in its home (runner/src/sessions.ts). The home volume can
// come from an imported archive: an id goes to the
// agent's CLI as an argument, so only one that is a session id is ever given back.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { SessionStore } from '../src/sessions.ts';
import { cleanupTmp, tmpDir } from './helpers.ts';

afterAll(cleanupTmp);

describe('SessionStore', () => {
  it('gives back a session id it kept, and never one that could be taken for an option or is no id at all', () => {
    const file = path.join(tmpDir('sessions-'), 'sessions.json');
    const kept = new SessionStore(file);
    kept.set('main', 'claude', '0b6f3a5e-6a1d-4c47-9d4f-0d3c2b1a9e8f');
    expect(new SessionStore(file).get('main', 'claude')).toBe('0b6f3a5e-6a1d-4c47-9d4f-0d3c2b1a9e8f');

    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      conversations: {
        main: { updatedAt: '', agents: { claude: '--dangerously-skip-permissions', codex: '-c', cursor: 'a b', antigravity: 42 } },
        other: { updatedAt: '', agents: { claude: 'ok-id_1.2:3' } },
        toString: { updatedAt: '', agents: {} },
      },
    }));
    const store = new SessionStore(file);
    expect(store.get('main', 'claude')).toBeNull();
    expect(store.get('main', 'codex')).toBeNull();
    expect(store.get('main', 'cursor')).toBeNull();
    expect(store.get('main', 'antigravity')).toBeNull();
    expect(store.get('other', 'claude')).toBe('ok-id_1.2:3');
    expect(store.get('constructor', 'claude')).toBeNull();
  });
});
