// What the hub keeps of a request to a runner while it waits for the answer, and what the page is told
// with the outcome: ids only, by kind, never what a request carries.

import { describe, expect, it } from 'vitest';
import type { TileScript } from '@tilee/rules/tile-script';
import { TriggerHub } from '../src/triggers.ts';
import { idFor } from './helpers.ts';

type Sent = Parameters<TriggerHub['send']>[1];

const code = { ephemeralKey: { kty: 'EC', crv: 'P-256', x: 'CARRIED-x', y: 'CARRIED-y' }, iv: 'CARRIED-iv', ciphertext: 'CARRIED-ciphertext' } as const;
const SCRIPT = { title: 'CARRIED', language: 'python', code: 'CARRIED', every: '1h', whileAsleep: true, secrets: ['CARRIED'] } as const satisfies TileScript;

/** Each kind with everything it can carry, what is kept of it, and what of that the page is not told. */
const KINDS: { [T in Sent['type']]: Array<{ sent: Extract<Sent, { type: T }>; kept: object; untold?: string[] }> } = {
  restore: [
    { sent: { type: 'restore', sha: 'abc1234' }, kept: { sha: 'abc1234' } },
    { sent: { type: 'restore', sha: 'abc1234', widget: 'notes' }, kept: { sha: 'abc1234', widget: 'notes' } },
  ],
  refresh: [{ sent: { type: 'refresh', widget: 'notes' }, kept: { widget: 'notes' } }],
  sync: [{ sent: { type: 'sync' }, kept: {} }],
  sleep: [{ sent: { type: 'sleep' }, kept: {} }],
  logout: [{ sent: { type: 'logout', agent: 'claude' }, kept: { agent: 'claude' } }],
  'login-start': [{ sent: { type: 'login-start', login: 'l1', agent: 'claude' }, kept: { login: 'l1', agent: 'claude' } }],
  'login-code': [{ sent: { type: 'login-code', login: 'l1', ...code }, kept: { login: 'l1' } }],
  'login-cancel': [{ sent: { type: 'login-cancel', login: 'l1' }, kept: { login: 'l1' } }],
  'agent-run': [
    {
      sent: {
        type: 'agent-run', run: 'r1', agent: 'codex', prompt: 'CARRIED', conversation: 'CARRIED', newConversation: true, mode: 'assistant', origin: 'chat', model: 'CARRIED', effort: 'CARRIED', raw: true, runToken: 'CARRIED',
        notes: { own: 'CARRIED', read: 'all' }, routine: { id: 'CARRIED', title: 'CARRIED', quiet: true }, attachments: [{ id: 'CARRIED', name: 'CARRIED', size: 1, type: 'CARRIED' }], language: 'de', ownMcp: 'CARRIED',
      },
      kept: { run: 'r1', agent: 'codex' },
      untold: ['run'],
    },
  ],
  'run-cancel': [{ sent: { type: 'run-cancel', run: 'r1' }, kept: { run: 'r1' }, untold: ['run'] }],
  'board-edit': [
    { sent: { type: 'board-edit', layout: { pinned: [{ widget: 'CARRIED', x: 0, y: 0, w: 1, h: 1 }] } }, kept: { edit: 'layout' } },
    { sent: { type: 'board-edit', theme: { version: 1, accent: 'CARRIED' } as never }, kept: { edit: 'theme' } },
    { sent: { type: 'board-edit', page: null }, kept: { edit: 'page' } },
  ],
  'access-set': [{ sent: { type: 'access-set', agent: 'claude', choice: 'always', signedInUntil: 'CARRIED' } as never, kept: { agent: 'claude' } }],
  pause: [{ sent: { type: 'pause', agent: 'claude', until: 'CARRIED' }, kept: { agent: 'claude' } }],
  resume: [{ sent: { type: 'resume', agent: 'claude' }, kept: { agent: 'claude' } }],
  'agent-check': [
    {
      sent: { type: 'agent-check', agent: 'claude', check: 'c1', runTokens: { builder: 'CARRIED', assistant: 'CARRIED' }, internet: 'sites', sites: ['CARRIED'], probe: 'CARRIED', probeRedirect: 'CARRIED' },
      kept: { agent: 'claude', check: 'c1' },
      untold: ['check'],
    },
  ],
  'secret-set': [{ sent: { type: 'secret-set', name: 'TOKEN', ...code }, kept: { name: 'TOKEN' } }],
  'secret-delete': [{ sent: { type: 'secret-delete', name: 'TOKEN' }, kept: { name: 'TOKEN' } }],
  'mail-set': [{ sent: { type: 'mail-set', server: 'imap.example.org', ...code }, kept: { server: 'imap.example.org' }, untold: ['server'] }],
  'mail-test': [{ sent: { type: 'mail-test' }, kept: {} }],
  'mail-delete': [{ sent: { type: 'mail-delete' }, kept: {} }],
  'connect-start': [{ sent: { type: 'connect-start', connect: 'n1', widget: 'notes' }, kept: { connect: 'n1', widget: 'notes' } }],
  'connect-code': [{ sent: { type: 'connect-code', connect: 'n1', ...code }, kept: { connect: 'n1' } }],
  'connect-cancel': [{ sent: { type: 'connect-cancel', connect: 'n1' }, kept: { connect: 'n1' } }],
  'library-take': [
    {
      sent: { type: 'library-take', entry: 'e1', version: 1, title: 'CARRIED', name: 'CARRIED', avoid: ['CARRIED'], files: [{ path: 'CARRIED', content: 'CARRIED' }], place: true, project: { name: 'CARRIED', lockSha256: 'CARRIED' }, playbook: { text: 'CARRIED', sha256: 'CARRIED' } },
      kept: { entry: 'e1' },
    },
  ],
  'script-write': [
    { sent: { type: 'script-write', script: SCRIPT, avoid: ['CARRIED'] }, kept: {} },
    { sent: { type: 'script-write', script: SCRIPT, widget: 'notes', base: 'CARRIED' }, kept: { widget: 'notes' } },
  ],
  'script-read': [{ sent: { type: 'script-read', widget: 'notes' }, kept: { widget: 'notes' } }],
  'memory-tile': [{ sent: { type: 'memory-tile', avoid: ['CARRIED'] }, kept: {} }],
  'library-update-check': [{ sent: { type: 'library-update-check', widget: 'notes', entry: 'e1' }, kept: { widget: 'notes', entry: 'e1' } }],
  'library-update': [
    {
      sent: { type: 'library-update', widget: 'notes', entry: 'e1', version: 2, base: 'CARRIED', files: [{ path: 'CARRIED', content: 'CARRIED' }], playbook: { text: 'CARRIED', sha256: 'CARRIED' }, playbookBase: 'CARRIED' },
      kept: { widget: 'notes', entry: 'e1' },
    },
  ],
  'playbook-set': [
    { sent: { type: 'playbook-set', widget: 'notes', on: false }, kept: { widget: 'notes' } },
    { sent: { type: 'playbook-set', widget: 'notes', on: true, text: 'CARRIED', sha256: 'CARRIED' }, kept: { widget: 'notes' } },
  ],
  'kept-verify': [{ sent: { type: 'kept-verify', refs: ['CARRIED'] }, kept: {} }],
  tiles: [{ sent: { type: 'tiles' }, kept: {} }],
};

describe('what the hub keeps of a request to a runner', () => {
  for (const [type, cases] of Object.entries(KINDS)) {
    it(`${type}: its ids, and the page hears those that are for it`, () => {
      for (const { sent, kept, untold = [] } of cases) {
        const written: unknown[] = [];
        const ended: Array<{ outcome: object; record: object }> = [];
        const triggers = new TriggerHub({ onOutcome: (_user, outcome, record) => void ended.push({ outcome, record }), onPresence: () => {} });
        triggers.connect(idFor('ann'), { send: (trigger) => void written.push(trigger), close: () => {} });
        const { id } = triggers.send(idFor('ann'), sent)!;
        expect(written).toEqual([{ ...sent, id }]);
        const waiting = triggers.pending(idFor('ann'));
        expect(waiting).toStrictEqual([{ id, type, ...kept }]);
        expect(JSON.stringify(waiting)).not.toContain('CARRIED');
        triggers.answer(idFor('ann'), id, true, '');
        const told = Object.fromEntries(Object.entries(kept).filter(([key]) => !untold.includes(key)));
        expect(ended).toStrictEqual([{ outcome: { id, type, ok: true, message: '', ...told }, record: { id, type, ...kept } }]);
      }
    });
  }
});

describe('a runner that comes back while the hub waits for its answer', () => {
  const connected = (triggers: TriggerHub, user = 'ann') => {
    const written: Array<{ id: string; type: string }> = [];
    triggers.connect(user, { send: (trigger) => void written.push(trigger as never), close: () => {} });
    return written;
  };

  it('is asked again what it was only asked, as what was sent may have gone into a dead connection', async () => {
    const triggers = new TriggerHub({ onOutcome: () => {}, onPresence: () => {} });
    connected(triggers);
    const { id } = triggers.send('ann', { type: 'script-read', widget: 'notes' })!;
    const answered = triggers.settled('ann', id)!;
    expect(connected(triggers)).toEqual([{ id, type: 'script-read', widget: 'notes' }]);
    expect(triggers.answer('ann', id, true, 'here it is')).toBe(true);
    expect(await answered).toMatchObject({ timedOut: false, outcome: { id, ok: true } });
    expect(connected(triggers), 'answered: not asked again').toEqual([]);
    triggers.close();
  });

  it('is not sent again what changes something, nor what another person’s was asked', () => {
    const triggers = new TriggerHub({ onOutcome: () => {}, onPresence: () => {} });
    connected(triggers);
    connected(triggers, 'ben');
    triggers.send('ann', { type: 'script-write', script: SCRIPT, widget: 'notes', base: 'b' });
    triggers.send('ann', { type: 'refresh', widget: 'notes' });
    triggers.send('ben', { type: 'script-read', widget: 'notes' });
    expect(connected(triggers)).toEqual([]);
    triggers.close();
  });
});
