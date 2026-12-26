// What nobody needs any more goes by itself: a run's temporary files with the run, and once a day the rest.

import { afterEach, describe, expect, test } from 'vitest';
import type { BoardResponse } from '../api/support/types.ts';
import { closeWorlds } from '../api/support/world.ts';
import { atHome } from './support/home.ts';
import { waitFor } from './support/wait.ts';
import { closeWorkspaces } from './support/workspace.ts';

afterEach(async () => {
  await closeWorkspaces();
  await closeWorlds();
});

const DAY = 24 * 60 * 60 * 1000;

describe('the temporary files of a run', () => {
  test('are gone when it is over, and those of a run that still goes stay', async () => {
    const { workspace, chat } = await atHome('claude');
    // All that is in the folders of the runs, and what these two leave in those for everybody.
    const left = () => workspace.asRoot('cd /tmp/board; find builder assistant -mindepth 1 | sort; find /tmp /var/tmp /dev/shm -name "of-a-*" | sort');
    await workspace.sh(`echo 'echo x > "$TMPDIR/of-a-look"; until [ -e /files/enough ]; do sleep 0.1; done' > /files/waits.sh
echo 'mkdir -p "$TMPDIR/deep/er" /tmp/of-a-build; for file in "$TMPDIR/deep/er/file" /tmp/of-a-build/file /var/tmp/of-a-build /dev/shm/of-a-build; do echo x > "$file"; done; chmod 0500 "$TMPDIR/deep/er"' > /files/writes.sh`);
    const assistant = await chat.says('Look [fake:run /files/waits.sh]', 'assistant');
    await waitFor(async () => (await left()).includes('assistant/of-a-look'), 15_000);
    await (await chat.says('Build [fake:run /files/writes.sh] [fake:say Built.]')).answer();
    await waitFor(async () => !(await left()).includes('of-a-build'), 15_000);
    expect(await left()).not.toContain('builder/');
    expect(await left()).toContain('assistant/of-a-look\n');

    await workspace.sh('touch /files/enough');
    await assistant.answer();
    await waitFor(async () => (await left()) === '', 15_000);
    expect(workspace.logged('tidy.')).toEqual([]);
  });
});

describe('once a day', { timeout: 60_000 }, () => {
  test('the records of chats that are over go, with what is old or has lost its tile, and nothing that somebody keeps', async () => {
    const { workspace, chat, page } = await atHome('codex');
    for (const [conversation, says] of [['builder', 'Build'], ['assistant', 'Hello']] as const) await (await chat.says(`${says} [fake:say Yes.]`, conversation)).answer();
    const { conversations } = JSON.parse(await workspace.as('runner', 'cat .board-runner/sessions.json')) as { conversations: Record<string, { agents: { codex: string } }> };
    const sessions = Object.entries(conversations);
    expect(sessions).toHaveLength(2);

    // What Codex writes down of a session, by the session's name in the hub. One is of no chat.
    const old = `touch -d '40 days ago'`;
    const record = (name: string) => `.codex/sessions/2026/11/02/rollout-${name}.jsonl`;
    await workspace.as('codex', ['mkdir -p .codex/sessions/2026/11/02', ...[...sessions.map(([, { agents }]) => agents.codex), 'of-a-routine'].map((name) => `echo x > ${record(name)}; ${old} ${record(name)}`)].join('; '));
    await workspace.sh(`mkdir -p widgets/clock /files/uploads/2026-11-02 .board/venvs/clock .board/venvs/gone .board/stray-long-ago .board/stray-now ~/.cache/pip/http ~/.cache/new
echo '{"version":1,"title":"Clock"}' > widgets/clock/widget.json; echo '<p>12</p>' > widgets/clock/index.html
echo x > /files/uploads/2026-11-02/letter.pdf; echo x > ~/.cache/pip/http/wheel; echo x > ~/.cache/new/wheel; echo x > ~/notes
${old} .board/stray-long-ago ~/.cache/pip/http/wheel ~/.cache/pip/http ~/.cache/pip ~/notes /files/uploads/2026-11-02/letter.pdf /files/uploads/2026-11-02`);
    await waitFor(async () => 'clock' in (await page.get<BoardResponse>('/api/board?view=draft')).widgets, 15_000);
    // The builder's chat begins anew, so its session is over.
    await chat.anew();

    // The last round was yesterday, and found a tile gone a week before.
    const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
    await workspace.as('runner', `echo '${JSON.stringify({ version: 1, lastRound: ago(1), withoutTile: { gone: ago(8) } })}' > .board-runner/tidy.json`);
    await workspace.stop();
    await workspace.start();
    await waitFor(() => workspace.logged('tidy.done').length > 0, 40_000);

    // The assistant's chat was the last that anything was said in.
    expect((await workspace.as('codex', 'find .codex/sessions -type f')).trim()).toBe(record(sessions.at(-1)![1].agents.codex));
    expect((await workspace.sh('ls .board/venvs; ls -d .board/stray-*; ls ~/.cache; ls ~/notes /files/uploads/2026-11-02')).trim().split(/\n+/)).toEqual(
      ['clock', '.board/stray-now', 'new', '/home/work/notes', '/files/uploads/2026-11-02:', 'letter.pdf'],
    );
    expect(workspace.log.filter((line) => /(warn|error) +tidy\./.test(line))).toEqual([]);
    // The next round is a day away, and what goes on is still known.
    const kept = JSON.parse(await workspace.as('runner', 'cat .board-runner/tidy.json')) as { lastRound: string; withoutTile: object };
    expect(kept.lastRound > ago(0.01)).toBe(true);
    expect(kept.withoutTile).toEqual({});
    expect(await (await chat.says('Go on [fake:say Of course.]', 'assistant')).answer()).toMatchObject({ text: 'Of course.' });
  });
});
