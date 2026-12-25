// What the assistant noted: its owner sees and corrects it at the page, between the runs that use it.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { BoardResponse } from '../api/support/types.ts';
import { waitFor } from '../api/support/wait.ts';
import { closeWorlds } from '../api/support/world.ts';
import { StandIn } from './support/agents.ts';
import { asAlice, atHome, type Home } from './support/home.ts';
import { APART, closeWorkspaces } from './support/workspace.ts';

let home: Home;

beforeEach(async () => {
  home = await atHome('claude');
  // Without users of their own nobody makes these folders before a run.
  if (!APART) await home.workspace.sh('mkdir -p memory/board memory/tiles/plants');
});
afterEach(async () => {
  await closeWorkspaces();
  await closeWorlds();
});

const notes = (what: 'list' | 'page' | 'change', body: Record<string, unknown>) => asAlice(home.world, 'POST', `/api/notes/${what}`, { set: null, ...body });
const outline = async (set: string | null = null) => (await notes('list', { set })).outline;
const pages = async (set: string | null = null) => (await outline(set)).entries.map(({ path, title, facts }: Record<string, unknown>) => [path, title, facts]);
/** The facts of a page, as a change names them. */
const facts = async (path: string) => (await notes('page', { path })).page.parts.flatMap((part: any) => (part.fact ? [part.fact] : [])) as { id: string; sha: string; text: string; source: string }[];
const says = async (text: string, conversation: 'assistant' | 'assistant:plants' = 'assistant') => (await (await home.chat.says(text, conversation)).answer()).text;
const refused = async (body: Record<string, unknown>) => (await home.world.api('POST', '/api/notes/change', { as: 'alice', body: { set: null, ...body } })).body.error.code;

const EMIL = '[fake:board notes new emil --title Emil --kind person] [fake:board notes add emil Swims --from you]';

describe('the notes', () => {
  test('are seen at the page and corrected there, and the assistant finds them so', async () => {
    expect(await says(`Note it ${EMIL}`)).toContain('Noted ');
    expect(await pages()).toEqual([['emil.md', 'Emil', 1]]);
    const [swims] = await facts('emil.md');
    expect(swims).toMatchObject({ text: 'Swims', source: 'you' });
    const [fact, text] = [{ id: swims!.id, sha: swims!.sha }, 'Swims on Fridays'];
    expect(JSON.stringify((await notes('change', { change: { do: 'change', path: 'emil.md', fact, text } })).page)).toContain(text);
    // What it was made from is another one now.
    expect(await refused({ change: { do: 'drop', path: 'emil.md', fact } })).toBe('notes_changed');
    expect(await says('Look [fake:board notes show emil] [fake:board notes add emil Runs --from you]')).toContain('Noted ');
    expect((await facts('emil.md')).map((fact) => [fact.text, fact.source])).toEqual([[text, 'corrected'], ['Runs', 'you']]);
    await notes('change', { change: { do: 'clear' } });
    expect(await pages()).toEqual([]);
    expect(home.workspace.log.join('\n')).not.toMatch(/emil|swims/i);
  });

  test('of a tile\'s chat are a set of their own', async () => {
    const { workspace, page, chat, world } = home;
    await workspace.sh(`mkdir -p widgets/plants; echo '{"version":1,"title":"Plants"}' > widgets/plants/widget.json; echo '<p>' > widgets/plants/index.html; echo 'cat memory/board/emil.md' > peek.sh; git add --all; git commit -qm Plants`);
    await waitFor(async () => 'plants' in (await page.get<BoardResponse>('/api/board?view=draft')).widgets, 15_000);
    await asAlice(world, 'POST', '/api/chat/tiles', { widget: 'plants' });
    await says(`Note it ${EMIL}`);
    const peeks = await chat.says('Note it [fake:board notes new soil --title Soil --kind topic] [fake:run peek.sh]', 'assistant:plants');
    const { text } = await peeks.answer();
    // Only where the users are apart are the other notes closed to it.
    expect(text).toMatch(APART ? /peek\.sh: exit 1: .*Permission denied/ : /peek\.sh: exit 0/);
    expect([await pages('plants'), await pages()]).toEqual([[['soil.md', 'Soil', 0]], [['emil.md', 'Emil', 1]]]);
    expect((await outline()).sets).toEqual([{ key: 'plants', files: 1 }]);
    // The board's chat may read all of them.
    expect(await says('Look [fake:run peek.sh]')).toContain('peek.sh: exit 0');
  });

  test('are not changed while the assistant works, and can be read', async () => {
    const [claude, change] = [new StandIn(home.workspace, 'claude'), { do: 'text', path: 'list.md', sha: null, text: 'Mine\n' }];
    const run = await home.chat.says(`Note it ${EMIL} [fake:mark noted] [fake:wait-for go]`, 'assistant');
    await waitFor(async () => (await pages()).length === 1, 15_000);
    expect(await refused({ change })).toBe('notes_working');
    await claude.goesOn('go');
    await run.answer();
    await notes('change', { change });
    expect(await pages()).toEqual([['emil.md', 'Emil', 1], ['list.md', 'List', 0]]);
  });

  test('stay as they are in a routine that only looks through them', async () => {
    const { world, workspace, chat } = home;
    await says(`Note it ${EMIL}`);
    const before = await notes('page', { path: 'emil.md' });
    const prompt = 'Look. [fake:board notes add emil Runs --from you] [fake:edit memory/board/emil.md] [fake:edit memory/board/new.md]';
    const { id } = await asAlice(world, 'POST', '/api/routines', { title: 'Tidy notes', prompt, schedule: { kind: 'monthly', day: 1, time: '10:00' }, tidies: true });
    const { run } = await asAlice(world, 'POST', `/api/routines/${id}/run`);
    const { told } = await chat.run(run.id).over();
    expect(told.map(({ role }) => role)).toEqual(['agent', 'notice']);
    expect(told[0]!.text).toMatch(/exit 1: .*This run only looks through the notes/);
    expect(told[1]!.text).toContain('memory/board/');
    expect(await notes('page', { path: 'emil.md' })).toEqual(before);
    // What it made is left for their owner to look at.
    expect((await pages()).map(([path]: string[]) => path)).toEqual(['emil.md', 'new.md']);
    expect(workspace.logged('run.notes-put-back')).toHaveLength(1);
  });
});
