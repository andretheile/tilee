// Puts what the drawing runs measured into one page, out/measured.md: a line per picture that has
// something to say, and how many had nothing.

import fs from 'node:fs';
import path from 'node:path';
import type { Measured } from './measure.ts';

export const OUT = path.join(import.meta.dirname, 'out');

const list = (found: Record<string, number | string>) =>
  Object.entries(found)
    .map(([what, value]) => `  - ${what}: ${value}`)
    .join('\n');

export default function report(): void {
  const files = fs.existsSync(OUT) ? fs.readdirSync(OUT).filter((file) => file.endsWith('.json')).sort() : [];
  const parts: string[] = [];
  let clean = 0;
  for (const file of files) {
    const seen = JSON.parse(fs.readFileSync(path.join(OUT, file), 'utf8')) as Measured;
    const said = [
      ...(seen.sideways > 0 ? [`- The page runs ${seen.sideways} px out of the window.`] : []),
      ...(Object.keys(seen.low).length ? [`- Text under 7:1, of ${seen.texts}:\n${list(seen.low)}`] : []),
      ...(Object.keys(seen.small).length ? [`- To press, under 44 px:\n${list(seen.small)}`] : []),
    ];
    if (said.length === 0) clean += 1;
    else parts.push(`## ${path.basename(file, '.json')}\n\n${said.join('\n')}`);
    fs.rmSync(path.join(OUT, file));
  }
  if (files.length === 0) return;
  fs.writeFileSync(path.join(OUT, 'measured.md'), `# What the pictures were measured for\n\n${clean} of ${files.length} have nothing to say.\n\n${parts.join('\n\n')}\n`);
  console.log(`\n${files.length} pictures and measured.md are in ${path.relative(process.cwd(), OUT)}; ${clean} have nothing to say.`);
}
