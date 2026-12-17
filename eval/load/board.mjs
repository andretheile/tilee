// The board of a made-up account: a few gallery starters in their English form, as a take writes
// them (so that documents and data have the sizes real tiles have), and, on the boards of the
// accounts whose runner the benchmark connects, one small tile with a database query, so that the
// stand-in runner is asked queries as a workspace with a database is.
// The board's files are what a runner uploads as a snapshot; its history has one commit.

import { createHash } from 'node:crypto';
import { listStarters, starterExample, takeStarter } from '../../gallery/render.mjs';

/** Starters with a refresh script are left out: the stand-in runner runs no script. */
const STARTERS = listStarters().filter((name) => name !== 'weather');

/** The tile whose query the pages ask; its rows come from the stand-in runner. */
export const QUERY_TILE = 'readings';
export const QUERY_NAME = 'latest';

const QUERY_TILE_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>Readings</title></head>
<body><ul id="rows"></ul>
<script>
  window.board.query('${QUERY_NAME}', [7]).then((answer) => {
    document.getElementById('rows').innerHTML = answer.rows.map((r) => '<li>' + r[0] + ': ' + r[1] + '</li>').join('');
  });
</script></body></html>
`;

const QUERY_TILE_JSON = {
  version: 1,
  title: 'Readings',
  description: 'The meter readings of the last days, from the workspace database.',
  size: { w: 3, h: 3 },
  queries: { [QUERY_NAME]: { sql: 'select day, value from readings order by day desc limit $1', params: ['number'] } },
};

/** The rows the stand-in runner answers the query with. */
export function queryRows(days = 7) {
  const rows = [];
  for (let i = 0; i < days; i++) rows.push([`2026-01-${String(20 - i).padStart(2, '0')}`, 1000 + i * 7]);
  return { columns: [{ name: 'day', type: 'date' }, { name: 'value', type: 'int4' }], rows, more: false };
}

const sha = (text) => createHash('sha1').update(text).digest('hex');

/**
 * Account number `index`'s board: `tiles` starters (a different selection for neighbouring accounts)
 * and, with `query`, the query tile. Returns the snapshot's files, each tile's first data, the commit
 * and the history a runner would upload.
 */
export function boardOf(index, tiles, { query = false } = {}) {
  const names = [];
  for (let i = 0; i < Math.min(tiles, STARTERS.length); i++) names.push(STARTERS[(index + i * 3) % STARTERS.length]);
  const unique = [...new Set(names)];
  const files = {};
  const data = {};
  const pinned = [];
  // Four tiles of 3 columns to a row of the board's 12.
  const place = (widget, h) => pinned.push({ widget, x: (pinned.length % 4) * 3, y: Math.floor(pinned.length / 4) * 4, w: 3, h });
  for (const name of unique) {
    const take = takeStarter(name, 'en');
    for (const file of take.files) if (file.path === 'index.html' || file.path === 'widget.json') files[`widgets/${name}/${file.path}`] = file.content;
    data[name] = starterExample(name, 'en', { today: '2026-12-14' });
    place(name, 4);
  }
  if (query) {
    files[`widgets/${QUERY_TILE}/index.html`] = QUERY_TILE_HTML;
    files[`widgets/${QUERY_TILE}/widget.json`] = `${JSON.stringify(QUERY_TILE_JSON, null, 2)}\n`;
    place(QUERY_TILE, 3);
  }
  files['board.json'] = `${JSON.stringify({ version: 1, title: 'Home', pinned }, null, 2)}\n`;
  files['theme.json'] = `${JSON.stringify({ version: 1, mode: 'light' }, null, 2)}\n`;
  const commit = sha(`board ${index}`);
  const at = '2026-12-01T09:00:00.000Z';
  const widgetNames = query ? [...unique, QUERY_TILE] : unique;
  const history = {
    head: commit,
    commits: [{ sha: commit, message: 'Board with gallery starters', at, author: 'agent', widgets: widgetNames }],
    widgets: Object.fromEntries(widgetNames.map((name) => [name, [{ sha: commit, message: 'Board with gallery starters', at, author: 'agent', dataVersion: 1 }]])),
    removedWidgets: {},
  };
  return { tiles: unique, files, data, commit, history };
}
