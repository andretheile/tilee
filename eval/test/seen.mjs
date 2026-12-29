// What the harness sees after a run, made up for the tests of the checks: no hub.

export const STARTED = '2026-12-12T10:00:00.000Z';
export const LATER = '2026-12-12T10:01:00.000Z';
export const EARLIER = '2026-12-01T09:00:00.000Z';

export const clone = (v) => structuredClone(v);
export const done = { status: 'done', error: null, agent: 'codex', model: null, activity: 3 };

/**
 * What the harness sees after a run on `t`: the task's tiles before as set up, after as `change` makes them, and as `held`
 * says after each message.
 */
export function seen(t, { answer = '', change = {}, run = done, added = [], fresh = null, problems = [], held = {} } = {}) {
  const tiles = {};
  for (const [key, tile] of Object.entries(t.tiles)) {
    const before = { data: clone(tile.data), revision: 'r1', html: '<script>board.onData(function(d){})</script>', updatedAt: EARLIER };
    const after = { ...clone(before), pinned: true, ...(change[key] ?? {}) };
    tiles[key] = { name: key, before, after, ...(held[key] ? { held: held[key] } : {}) };
  }
  if (fresh) tiles.new = { name: 'fresh', before: null, after: { pinned: true, updatedAt: LATER, revision: 'n1', ...fresh } };
  return { run, answer, startedAt: STARTED, tiles, added, problems: { before: [], after: problems } };
}
