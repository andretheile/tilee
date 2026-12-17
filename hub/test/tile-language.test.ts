// A tile in the page's language: the language a frame's address names (frameLanguage), a
// widget.json's `en`/`de` (validateManifest, a viewer's manifest, manifestTitle), what of a
// page's strings block the hub could not fill, among the board's problems (loadWorkspace), and a
// taken starter named in the account's language wherever the hub names a tile to its person.

import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { takeStarter } from '../../gallery/render.mjs';
import { takenHash } from '../../rules/taken.ts';
import { viewerManifest } from '../src/shares.ts';
import { frameLanguage, manifestConnect, manifestStep, manifestTitle, type LibraryEntry, type PlaybooksResponse, type Problem, type SearchResponse } from '../src/shared/types.ts';
import { validateManifest } from '../src/validate.ts';
import { loadWorkspace } from '../src/workspace.ts';
import { boardFiles, copyFixture, removeTempDirs } from './helpers.ts';
import { createWorld } from './world.ts';

afterAll(removeTempDirs);

describe("a frame's language", () => {
  it('is the language of a locale of the page, whatever its region; anything else is English', () => {
    for (const de of ['de', 'de-AT', 'de-CH', 'de-de']) expect(frameLanguage(de), de).toBe('de');
    for (const en of ['en', 'en-gb', 'en-a']) expect(frameLanguage(en), en).toBe('en');
    for (const odd of ['', 'fr', 'DE', 'de_DE', 'de-', 'de-AT-1-2-3', 'de-toolongtag', '"><b>']) expect(frameLanguage(odd), odd).toBe('en');
  });
});

describe('en and de in widget.json', () => {
  const read = (raw: Record<string, unknown>) => {
    const problems: Problem[] = [];
    const manifest = validateManifest({ title: 'Shopping', ...raw }, 'widgets/shopping/widget.json', problems);
    return { manifest, messages: problems.map((p) => p.message) };
  };

  it('are read without a word: the title, description, connect title and steps in each language', () => {
    const en = { title: 'Shopping', description: 'What to buy.', connect: 'Connect the shop', steps: { shop: 'Sign in to the shop' } };
    const de = { title: 'Einkaufen', description: 'Was zu kaufen ist.' };
    const { manifest, messages } = read({ en, de });
    expect(messages).toEqual([]);
    expect(manifest).toMatchObject({ title: 'Shopping', en, de });
    expect(manifestTitle(manifest!, 'de')).toBe('Einkaufen');
    expect(manifestTitle(manifest!, 'en')).toBe('Shopping');
  });

  it("give the connect button's and the set-up steps' titles in each language, else the tile's own", () => {
    const raw = {
      connect: { command: './connect.mjs', title: 'Connect the shop' },
      setup: [{ id: 'shop', title: 'Sign in to the shop', does: 'connect' }, { id: 'list', title: 'Choose a list', does: 'connect' }],
      de: { connect: 'Laden verbinden', steps: { shop: 'Beim Laden anmelden' } },
    };
    const { manifest, messages } = read(raw);
    expect(messages).toEqual([]);
    expect(manifestConnect(manifest!, 'de')).toBe('Laden verbinden');
    expect(manifestConnect(manifest!, 'en')).toBe('Connect the shop');
    expect(manifest!.setup!.map((step) => manifestStep(manifest!, step, 'de'))).toEqual(['Beim Laden anmelden', 'Choose a list']);
    expect(manifest!.setup!.map((step) => manifestStep(manifest!, step, 'en'))).toEqual(['Sign in to the shop', 'Choose a list']);
    // Without a connect script there is no button, whatever `de` says.
    expect(manifestConnect(read({ de: { connect: 'Verbinden' } }).manifest!, 'de')).toBeUndefined();
  });

  it('name the tile by its title where a language gives none; title stays required', () => {
    const { manifest } = read({ de: { description: 'Nur eine Beschreibung.' } });
    expect(manifestTitle(manifest!, 'de')).toBe('Shopping');
    const problems: Problem[] = [];
    expect(validateManifest({ en: { title: 'Shopping' } }, 'widget.json', problems)).toBeNull();
  });

  it('leave out what is not right, with a warning, and keep the rest of the tile', () => {
    const { manifest, messages } = read({ en: 'Shopping', de: { title: '', description: 'x'.repeat(501), steps: { 'Bad Id': 'x' }, colour: 'red', connect: 'Verbinden' } });
    expect(manifest).toMatchObject({ title: 'Shopping', de: { connect: 'Verbinden' } });
    expect(manifest).not.toHaveProperty('en');
    expect(messages).toEqual([
      'en must be { "title", "description", "connect", "steps" }, the tile\'s words in English; it is ignored',
      'de.colour is not a known field and is ignored',
      'de.title must be a text of 1 to 80 characters; it is ignored',
      'de.description must be a text of 1 to 500 characters; it is ignored',
      'de.steps must give each step of "setup" a title of 1 to 80 characters, by its id; it is ignored',
    ]);
  });

  it("go to a viewer with the title and description only", () => {
    const { manifest } = read({ en: { title: 'Shopping', connect: 'Connect' }, de: { title: 'Einkaufen', steps: { a: 'Schritt' } } });
    const seen = viewerManifest(manifest!);
    expect(seen.en).toEqual({ title: 'Shopping' });
    expect(seen.de).toEqual({ title: 'Einkaufen' });
  });
});

describe("a page's strings block among the board's problems", () => {
  it('tells each place the hub cannot fill once, as a warning of the page; a page without a block tells nothing', async () => {
    const dir = await copyFixture();
    const page = [
      '<p>{{t.hello}}</p>',
      '<p>{{t.onlyEn}}</p>',
      '<p>{{t.gone}}</p>',
      '<script type="application/json" data-board-strings>{"en":{"hello":"Hello","onlyEn":"Only"},"de":{"hello":"Hallo"}}</script>',
    ].join('\n');
    await fs.writeFile(path.join(dir, 'widgets/notes/index.html'), page);
    const problems = (await loadWorkspace(dir)).problems.filter((p) => p.file === 'widgets/notes/index.html');
    expect(problems.map((p) => [p.level, p.message])).toEqual([
      ['warning', 'line 4: the strings block: "onlyEn" has a string in en but none in de'],
      ['warning', 'line 3: {{t.gone}} has no string in en in the strings block; it is shown as it is'],
      ['warning', 'line 2: {{t.onlyEn}} has no string in de in the strings block; it is shown as it is'],
      ['warning', 'line 3: {{t.gone}} has no string in de in the strings block; it is shown as it is'],
    ]);
    await fs.writeFile(path.join(dir, 'widgets/notes/index.html'), '<p>{{t.hello}}</p>');
    expect((await loadWorkspace(dir)).problems.filter((p) => p.file === 'widgets/notes/index.html')).toEqual([]);
  });
});

describe("a taken starter, named to a German account", () => {
  it('by its German title: a tile chat the page opens without a title, its instructions, the search, "On your board"', async () => {
    const world = await createWorld({ routineTickMs: 0 });
    try {
      world.addUser('alice');
      // The to-do list as a take writes it (the same for everyone, its widget.json's own title English), with its record.
      const taken = takeStarter('todo').files.map((f) => ({ path: f.path, content: f.content }));
      const manifest = JSON.parse(taken.find((f) => f.path === 'widget.json')!.content);
      manifest.from.hash = takenHash(taken);
      const files = boardFiles({
        'widgets/todo/index.html': taken.find((f) => f.path === 'index.html')!.content,
        'widgets/todo/widget.json': JSON.stringify(manifest),
        'playbooks/todo.md': '# To-do\n\nAnswer with the open tasks.\n',
      });
      expect((await world.api('PUT', '/api/workspace/snapshot/draft', { token: 'alice', body: { commit: 'abc1234', files } })).status).toBe(200);
      const published = { ...files };
      delete published['playbooks/todo.md'];
      expect((await world.api('PUT', '/api/workspace/snapshot/published', { token: 'alice', body: { commit: 'abc1234', files: published } })).status).toBe(200);
      expect((await world.api('PUT', '/api/me', { as: 'alice', body: { language: 'de' } })).status).toBe(200);

      const chat = await world.api('POST', '/api/chat/tiles', { as: 'alice', body: { widget: 'todo' } });
      expect(chat.status, chat.text).toBe(201);
      expect(chat.body.tileChat.title).toBe('Aufgaben');
      const playbooks = (await world.api<PlaybooksResponse>('GET', '/api/playbooks', { as: 'alice' })).body.playbooks;
      expect(playbooks.find((p) => p.widget === 'todo')?.title).toBe('Aufgaben');
      // Found by its German title, and named by it.
      const found = await world.api<SearchResponse>('POST', '/api/widgets/search', { as: 'alice', body: { q: 'aufgaben' } });
      expect(found.status, found.text).toBe(200);
      expect(found.body.matches.find((m) => m.kind === 'own' && m.widget === 'todo')).toMatchObject({ title: 'Aufgaben' });
      const card = await world.api<LibraryEntry>('GET', '/api/library/st_todo', { as: 'alice' });
      expect(card.body.onBoard).toEqual([expect.objectContaining({ widget: 'todo', title: 'Aufgaben' })]);
    } finally {
      await world.close();
    }
  });
});
