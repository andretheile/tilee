// The files of the tiles that the workspace itself writes for a person, as crates/rules has them
// (manifest and own_script.rs): for boards that start with such a tile, and for the runner that the
// tests play (fake-runner.ts).

import type { ScriptLanguage, TileScript } from '../../shell/src/rules/tile-script.ts';

/** The files that a take may bring. */
export const TAKE_FILE = /^(?:index\.html|widget\.json|(?:refresh|connect|job)\.[a-z0-9]{1,8})$/;

/** The folder of the tile of what the assistant knows (then `-2` and on, where the name is taken), and its widget.json. */
export const MEMORY_TILE = 'memory';
export const memoryManifest = (): string =>
  `${JSON.stringify({ version: 1, title: 'Memory', kind: 'memory', size: { w: 4, h: 4 }, de: { title: 'Gedächtnis' } }, null, 2)}\n`;

/** The file that a script is in, by its language, and the line that names what runs it. */
const SCRIPTS: Record<ScriptLanguage, { file: string; runs: string }> = {
  python: { file: 'refresh.py', runs: '#!/usr/bin/env python3' },
  javascript: { file: 'refresh.mjs', runs: '#!/usr/bin/env node' },
  shell: { file: 'refresh.sh', runs: '#!/usr/bin/env bash' },
};

/** The files of a script's tile. `manifest` is the widget.json it has already: what the person's form does not say stays as it is. */
export function scriptFiles({ language, code, title, every, whileAsleep, secrets }: TileScript, manifest: Record<string, unknown> = { version: 1, kind: 'script', size: { w: 4, h: 3 } }): { path: string; content: string }[] {
  const { file, runs } = SCRIPTS[language];
  const text = code.replace(/\r\n?/g, '\n').replace(/\n*$/, '\n');
  const { whileAsleep: _, secrets: __, ...before } = (manifest.refresh ?? {}) as Record<string, unknown>;
  const refresh = { ...before, command: `./${file}`, every, ...(whileAsleep ? { whileAsleep } : {}), ...(secrets.length > 0 ? { secrets } : {}) };
  return [
    { path: 'widget.json', content: `${JSON.stringify({ ...manifest, title, refresh }, null, 2)}\n` },
    { path: file, content: text.startsWith('#!') ? text : `${runs}\n${text}` },
  ];
}

/** The script of a tile's folder, given its files; null when somebody gave it another form. */
export function scriptOf(files: ReadonlyMap<string, string>): TileScript | null {
  const { kind, title, refresh } = JSON.parse(files.get('widget.json') ?? '{}') as { kind?: string; title: string; refresh?: { command: string; every: string; whileAsleep?: boolean; secrets?: string[] } };
  const [language, { file, runs }] = (Object.entries(SCRIPTS) as [ScriptLanguage, { file: string; runs: string }][]).find(([, script]) => refresh?.command === `./${script.file}`) ?? [null, SCRIPTS.shell];
  if (kind !== 'script' || !refresh || !language) return null;
  const text = files.get(file) ?? '';
  return { title, language, code: text.startsWith(`${runs}\n`) ? text.slice(runs.length + 1) : text, every: refresh.every, whileAsleep: refresh.whileAsleep === true, secrets: refresh.secrets ?? [] };
}
