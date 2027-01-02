// What the documents say of the repository: every link in them leads somewhere, every section of the handbook that
// something names is there, and the two maps (CONTRIBUTING.md, "The folders", and crates/README.md) are whole.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../..');
const HANDBOOK = 'docs/running-a-server.md';
const read = (file: string): string => fs.readFileSync(path.join(ROOT, file), 'utf8');
const git = (...args: string[]): string[] => execFileSync('git', [...args], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter((file) => file && fs.existsSync(path.join(ROOT, file)));

/** A document without its blocks of code, in which a line with # is no heading. */
const prose = (file: string): string => read(file).replace(/^( *)```[\s\S]*?^\1```$/gm, '');
const headings = (file: string): string[] => [...prose(file).matchAll(/^#{1,6} (.+)$/gm)].map(([, heading]) => heading!.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replaceAll('`', '').trim());

/** The names that GitHub gives a document's headings in links. */
const anchors = (() => {
  const known = new Map<string, Set<string>>();
  return (file: string): Set<string> => {
    let names = known.get(file);
    if (!names) {
      known.set(file, (names = new Set()));
      for (const heading of headings(file)) {
        const name = heading.toLowerCase().replace(/[^\p{L}\p{N}_\- ]/gu, '').replaceAll(' ', '-');
        let free = name;
        for (let n = 1; names.has(free); n++) free = `${name}-${n}`;
        names.add(free);
      }
    }
    return names;
  };
})();

describe('the documents', () => {
  it('have no link that leads nowhere', () => {
    const wrong: string[] = [];
    let links = 0;
    for (const file of git('ls-files', '-z', '--cached', '--others', '--exclude-standard', '*.md')) {
      for (const [, inText, inTag] of prose(file).matchAll(/\]\(([^)\s]+)\)|(?:src|href)="([^"]+)"/g)) {
        const link = (inText ?? inTag)!;
        if (/^([a-z]+:|\/)/.test(link)) continue;
        links += 1;
        const [to, anchor] = link.split('#');
        const target = to ? path.join(path.dirname(file), to) : file;
        if (!fs.existsSync(path.join(ROOT, target)) || (anchor && target.endsWith('.md') && !anchors(target).has(anchor))) wrong.push(`${file}: ${link}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(links).toBeGreaterThan(400);
  });

  it('have each section of the handbook that a program, a setting or a comment names', () => {
    const sections = new Set(headings(HANDBOOK));
    const wrong: string[] = [];
    let named = 0;
    for (const file of git('grep', '-lz', path.basename(HANDBOOK))) {
      // A comment that goes on in the next line is one text, and a quote inside a quote is a quote.
      const text = read(file).replace(/\n\s*(?:#|\/\/[/!]?|\*)? ?/g, ' ').replaceAll('\\"', '"');
      for (const [, section] of text.matchAll(/running-a-server\.md`?,? \(?["“„]([A-Z][^"“”]+)["“”]/g)) {
        named += 1;
        if (!sections.has(section!)) wrong.push(`${file}: ${section}`);
      }
      for (const [, anchor] of text.matchAll(/running-a-server\.md#([\w-]+)/g)) if (!anchors(HANDBOOK).has(anchor!)) wrong.push(`${file}: #${anchor}`);
    }
    expect(wrong).toEqual([]);
    expect(named).toBeGreaterThan(50);
  });
});

describe('the maps', () => {
  const rows = (text: string): string[] => [...text.matchAll(/^\| \[?`([^`]+)`/gm)].map(([, name]) => name!);

  it('CONTRIBUTING.md has a line for each folder', () => {
    const folders = new Set(git('ls-files', '-z').filter((file) => file.includes('/')).map((file) => `${file.split('/')[0]}/`));
    const table = /^## The folders\n([\s\S]*?)^## /m.exec(read('CONTRIBUTING.md'))![1]!;
    expect(rows(table).sort()).toEqual([...folders].sort());
  });

  it('crates/README.md says of each crate what the crate says of itself', () => {
    const map = read('crates/README.md');
    const crates = fs.globSync('crates/*/Cargo.toml', { cwd: ROOT }).map((file) => path.basename(path.dirname(file)));
    expect(rows(map).sort()).toEqual(crates.sort());
    for (const name of crates) {
      const about = /^description = "(.*)"$/m.exec(read(`crates/${name}/Cargo.toml`))![1]!;
      expect(map).toContain(`| [\`${name}\`](${name}/) | ${about} |\n`);
    }
  });
});
