// What the hub's own lists say of the agents: their names, the internet each can give, and the points
// of its separation that it cannot keep or that are not built.

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SIGN_IN_HOSTS } from '../src/logins.ts';
import { cannotSentence } from '../src/said.ts';
import { AGENT_LABELS, AGENT_NAMES, AGENT_NAMES_TEXT, INTERNET_LEVELS, internetFit, newestSeparationRev, SEPARATION_NOT_BUILT, SEPARATION_NOT_POSSIBLE, separationPoints } from '../src/shared/types.ts';

const cannotText = (...args: Parameters<typeof cannotSentence>) => cannotSentence(...args)?.text ?? null;

describe('the agents', () => {
  it('have a name and a label each; one that takes only keys has no host to sign in at', () => {
    expect(AGENT_LABELS).toMatchObject({ copilot: 'GitHub Copilot CLI', opencode: 'OpenCode' });
    expect(AGENT_NAMES_TEXT).toBe('agents are "claude", "codex", "grok", "antigravity", "copilot" and "opencode"');
    expect(AGENT_NAMES.at(-1)).toBe('opencode');
    expect(SIGN_IN_HOSTS.opencode).toEqual([]);
  });

  it('names the most open level an agent gives that is not more open than asked; with none, its runs do not start', () => {
    expect(internetFit('sites', ['off', 'search'])).toEqual({ kind: 'stricter', given: 'search' });
    expect(internetFit('open', ['off', 'search', 'sites'])).toEqual({ kind: 'stricter', given: 'sites' });
    expect(internetFit('search', ['off', 'open'])).toEqual({ kind: 'stricter', given: 'off' });
    // Never more than asked: an agent whose search has no switch does not start a run at "off".
    expect(internetFit('off', ['search', 'open'])).toEqual({ kind: 'refuses', can: ['search', 'open'] });
    expect(internetFit('search', ['open'])).toEqual({ kind: 'refuses', can: ['open'] });
    expect(internetFit('sites', INTERNET_LEVELS)).toEqual({ kind: 'gives' });
    expect(internetFit('sites', null)).toBeNull();
    expect(cannotText('Codex', 'search', ['off', 'open'])).toBe('Codex cannot be kept to searching; it will have no web tools.');
    expect(cannotText('Codex', 'sites', ['off', 'open'])).toBe('Codex cannot limit pages to your sites; it will have no web tools.');
    expect(cannotText('Antigravity', 'off', ['search', 'open'])).toBe(
      'Antigravity cannot switch its web search off, so its runs will not start at “off”: choose another agent, or one of the levels “search” or “open”.',
    );
    // An agent whose web tools have no switch at all.
    expect(cannotText('Example CLI', 'search', ['open'])).toBe('Example CLI cannot be kept to searching, so its runs will not start at “search”: choose another agent, or the level “open”.');
    expect(cannotText('Claude Code', 'search', INTERNET_LEVELS)).toBeNull();
  });});

describe('what each CLI cannot do at all, and what is not built for it', () => {
  // The hub's two lists against the runner's adapters: for the
  // way the adapter runs the CLI now (its separationRev), the points it calls `not_possible` and
  // `not_built` are exactly the hub's; and that way is the newest the hub's lists know, so that an
  // adapter that raises its number without the hub learning what changed fails here.
  const dir = path.join(import.meta.dirname, '..', '..', 'runner', 'src', 'agents');
  const adapter = (file: string) => {
    const source = fs.readFileSync(path.join(dir, file), 'utf8');
    const separation = /separation:\s*\{([^}]*)\}/.exec(source);
    const rev = /separationRev:\s*(\d+)/.exec(source);
    expect(separation, `${file} has a separation`).not.toBeNull();
    expect(rev, `${file} has a separationRev`).not.toBeNull();
    const points = (state: string) => [...separation![1]!.matchAll(new RegExp(`(commands|tools|network):\\s*'${state}'`, 'g'))].map((m) => m[1]!).sort();
    return { rev: Number(rev![1]), notPossible: points('not_possible'), notBuilt: points('not_built') };
  };

  it.each([
    ['claude', 'claude.ts'],
    ['codex', 'codex.ts'],
    ['grok', 'grok.ts'],
    ['antigravity', 'antigravity.ts'],
    ['copilot', 'copilot.ts'],
    ['opencode', 'opencode.ts'],
  ] as const)('%s: the hub\'s lists are its adapter\'s, point for point, for the newest way of running it', (agent, file) => {
    const found = adapter(file);
    expect([...separationPoints(SEPARATION_NOT_POSSIBLE, agent, found.rev)].sort(), `${agent}: not possible at separationRev ${found.rev}`).toEqual(found.notPossible);
    expect([...separationPoints(SEPARATION_NOT_BUILT, agent, found.rev)].sort(), `${agent}: not built at separationRev ${found.rev}`).toEqual(found.notBuilt);
    expect(found.rev, `${agent}: the adapter's separationRev is the newest the hub's lists know`).toBe(newestSeparationRev(agent));
  });

  it('take a number from its entry on', () => {
    expect(separationPoints(SEPARATION_NOT_BUILT, 'opencode', 7)).toEqual([]);
    expect(separationPoints(SEPARATION_NOT_BUILT, 'antigravity', 1)).toEqual(['commands', 'tools']);
    expect(separationPoints(SEPARATION_NOT_POSSIBLE, 'antigravity', 1)).toEqual(['network']);
    for (const rev of [2, 3]) {
      expect(separationPoints(SEPARATION_NOT_BUILT, 'antigravity', rev)).toEqual([]);
      expect(separationPoints(SEPARATION_NOT_POSSIBLE, 'antigravity', rev)).toEqual([]);
    }
    for (const agent of ['claude', 'codex', 'grok', 'copilot'] as const) {
      for (const rev of [1, 2]) expect([...separationPoints(SEPARATION_NOT_BUILT, agent, rev), ...separationPoints(SEPARATION_NOT_POSSIBLE, agent, rev)]).toEqual([]);
    }
    // OpenCode's first way counts as not built; its second is the one confirmed against the real 1.19.6.
    expect(separationPoints(SEPARATION_NOT_BUILT, 'opencode', 1)).toEqual(['commands', 'tools', 'network']);
    expect([...separationPoints(SEPARATION_NOT_BUILT, 'opencode', 2), ...separationPoints(SEPARATION_NOT_POSSIBLE, 'opencode', 2)]).toEqual([]);
  });
});
