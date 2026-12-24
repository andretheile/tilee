// What a runner uploads.

/** Files of a small board, as a runner would upload them. */
export function boardFiles(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    'board.json': JSON.stringify({ version: 1, title: 'Snapshot board', pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }] }),
    'theme.json': JSON.stringify({ version: 1, mode: 'dark' }),
    'widgets/todo/index.html': '<!doctype html><p>todo v1</p>',
    'widgets/todo/widget.json': JSON.stringify({ version: 1, title: 'Todo', refresh: { command: './refresh.mjs', every: '15m' } }),
    'widgets/notes/index.html': '<!doctype html><p>notes</p>',
    'widgets/notes/widget.json': JSON.stringify({ version: 1, title: 'Notes' }),
    ...overrides,
  };
}

/** The body of a site's upload, as the runner makes it. */
export function siteUploadBody(upload: { commit: string | null; hash: string; manifestText: string; files: { path: string; bytes: Uint8Array }[] }): Buffer {
  const header = JSON.stringify({ version: 1, commit: upload.commit ?? '', hash: upload.hash, site: upload.manifestText, files: upload.files.map((f) => ({ path: f.path, size: f.bytes.length })) });
  return Buffer.concat([Buffer.from(`${header}\n`), ...upload.files.map((f) => Buffer.from(f.bytes))]);
}

/** What the runner reports with every agent: the levels of internet it gives (here all of them), the way it runs it, and the models its CLI listed (none). */
export const RUNS_WITH = { internetLevels: ['off', 'search', 'sites', 'open'], separationRev: 1, models: [] as string[] };

/** A runner's report with Claude Code signed in and Codex installed but not signed in. */
export const REPORT = {
  agents: {
    claude: { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '', ...RUNS_WITH },
    codex: { installed: true, version: '0.172.0', signedIn: false, method: null, expiresAt: null, detail: '', ...RUNS_WITH },
    grok: { installed: false, version: null, signedIn: null, method: null, expiresAt: null, detail: '', ...RUNS_WITH },
  },
};
