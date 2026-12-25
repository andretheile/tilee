// The originals that a tile keeps: they stay as they came, whatever the workspace does, until their person removes them.
// Only a workspace whose users are apart has any, so these tests are for the runner in its container.

import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { waitFor } from './support/wait.ts';
import { closeWorlds, type World } from '../api/support/world.ts';
import type { Chat } from './support/chat.ts';
import { asAlice, atHome } from './support/home.ts';
import type { Page } from './support/page.ts';
import { closeWorkspaces, type Workspace } from './support/workspace.ts';

let world: World;
let workspace: Workspace;
let page: Page;
let chat: Chat;

const kept = (page_ = '') => page.get(`/api/kept${page_}`);
const does = (method: string, path: string, body?: unknown) => asAlice(world, method, path, body);
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
/** Each kept file of the list, and what is known of it. */
const names = async () => (await kept()).files.map((file: { widget: string; name: string; status: string }) => `${file.widget}/${file.name} ${file.status}`);

/** Has the script of a tile run these commands, and tells what each said and with what it ended. */
async function script(tile: string, ...commands: string[]): Promise<string[]> {
  const manifest = { version: 1, title: tile, refresh: { command: './run.sh', every: '6h' } };
  await workspace.sh(`mkdir -p widgets/${tile}; cd widgets/${tile}; echo '<p>${tile}</p>' > index.html; rm -f run.sh; cat > run.sh <<'END'
#!/bin/sh
board() { ../../bin/board "$@"; }
does() { said=$(eval "$1" 2>&1); echo "$? $said" | node -p 'JSON.stringify(require("node:fs").readFileSync(0, "utf8").trim())'; }
{ ${commands.map((command) => `does '${command}'`).join('; ')}; } | node -p '"[" + require("node:fs").readFileSync(0, "utf8").trim().replaceAll("\\n", ",") + "]"' > "$TMPDIR/said"
board data set ${tile} "$TMPDIR/said"
END
chmod +x run.sh; echo '${JSON.stringify(manifest)}' > widget.json`);
  await waitFor(async () => tile in (await page.get('/api/board?view=draft')).widgets);
  expect(await page.asks('POST', `/api/workspace/refresh/${tile}`)).toMatchObject({ ok: true });
  return (await page.get(`/api/data/${tile}`)).data;
}

describe('the originals of a tile', () => {
  beforeEach(async () => {
    ({ world, workspace, page, chat } = await atHome('claude'));
  });
  afterEach(async () => {
    await closeWorkspaces();
    await closeWorlds();
  });

  test('are kept as they came, and once', async () => {
    await workspace.sh('printf "km;12\\n" > /files/run.csv; echo mine > notes.txt');
    const [first, again, other, own, list] = await script(
      'watch',
      'board file keep /files/run.csv',
      'echo changed > /files/run.csv; board file keep /files/run.csv',
      'board file keep /files/run.csv --name "run 2.csv"',
      'board file keep ../../notes.txt',
      'board file kept --limit 2',
    );
    expect(first).toBe(`0 Kept /files/kept/watch/run.csv (6 bytes, sha256 ${sha256('km;12\n')}). Nothing in the workspace can change or remove it; only the person removes it, on the page (Settings, Database).`);
    expect(again).toBe('1 board: "run.csv" is kept for watch already and is never replaced; keep it under another name (--name)');
    expect([other, own]).toEqual([expect.stringMatching(/^0 Kept \/files\/kept\/watch\/run 2\.csv \(8 bytes/), expect.stringMatching(/^0 Kept \/files\/kept\/watch\/notes\.txt \(5 bytes/)]);
    expect(list).toMatch(/^0 3 kept original\(s\), 19 bytes in all; 1 to 2 shown \(--offset, --limit\)\.\nwatch\/notes\.txt\t5\t[0-9a-f]{16}\t20..-..-..\nwatch\/run 2\.csv\t8\t/);

    const file = { widget: 'watch', name: 'run.csv', bytes: 6, sha256: sha256('km;12\n'), keptAt: expect.any(String), status: 'unchecked' };
    expect(await kept('?offset=2&limit=1')).toMatchObject({ available: true, files: [file], total: 3, bytes: 19, unrecorded: 0, verifying: false });
    // Whoever works in the workspace may read them, and that is all.
    expect(await workspace.sh('cat /files/kept/watch/run.csv')).toBe('km;12\n');
    for (const harm of ['echo x > /files/kept/watch/run.csv', 'rm -f /files/kept/watch/run.csv', 'touch /files/kept/watch/new', 'mkdir /files/kept/new', 'ls /files/kept/.incoming', 'mv /files/kept /files/other']) {
      await expect(workspace.sh(harm), harm).rejects.toThrow();
    }
    // It counts at once.
    await waitFor(async () => (await page.get('/api/me/storage')).workspace?.files >= 19);
  });

  test('are only what its script may read', async () => {
    await workspace.sh(`echo x > /files/x; ln -s x /files/link; ln -s /files /files/way; mkfifo /files/pipe; (umask 077; echo mine > /files/closed)`);
    const said = await script(
      'watch',
      'ln -s /home/runner/.board/secrets.json "$TMPDIR/s"; board file keep "$TMPDIR/s"',
      ...['/files/link', '/files/way/x', '/files/pipe', '/files/closed', '/files/none', '/files', '/etc/passwd', '/workspace/.git/config', '/files/kept/watch/x'].map((path) => `board file keep ${path}`),
      'board file keep /files/x --name .hidden',
      'board file keep /files/x --name ../other',
    );
    const starts = [
      'only a file in /files or in the workspace\'s repository can be kept',
      '/files/link is a link; keep the file itself',
      '/files/way is a link; nothing is kept through a link',
      '/files/pipe is not a regular file',
      '/files/closed: ',
      '/files/none: ',
      'only a file in',
      'only a file in',
      'nothing in /workspace/.git/ can be kept',
      '/files/kept/ is kept already',
      'a kept name is one part of a path without a leading dot',
      'a kept name is one part of a path without a leading dot',
    ];
    expect(said).toEqual(starts.map((start) => expect.stringContaining(`1 board: ${start}`)));
    expect(await kept()).toMatchObject({ available: true, files: [], total: 0 });

    // An agent keeps none for anybody, and sees what there is.
    const asks = async (agent: 'builder' | 'assistant', command: string) => {
      const said = `/home/${agent === 'builder' ? 'work' : 'quiet'}/said`;
      await workspace.sh(`printf '%s\\n' '#!/bin/sh' '${command} > ${said} 2>&1' > do.sh; chmod +x do.sh`);
      await (await chat.says('Do it [fake:run do.sh]', agent)).answer();
      return workspace.asRoot(`cat ${said}`);
    };
    const refused = (whose: string) => `board: Only a widget's script or job keeps a file in /files/kept/, and this request came from ${whose}.\n`;
    expect(await asks('builder', 'bin/board file keep /files/x')).toBe(refused("a builder's run"));
    expect(await asks('assistant', 'bin/board file keep /files/x')).toBe(refused("an assistant's or routine's run"));
    expect(await asks('assistant', 'bin/board file kept')).toBe('0 kept original(s), 0 bytes in all.\n');
  });

  test('are checked and removed by their person', async () => {
    await workspace.sh('for name in a b c; do echo $name > /files/$name; done');
    await script('watch', 'board file keep /files/a', 'board file keep /files/b', 'board file keep /files/c');
    await workspace.asRoot('echo tampered > /files/kept/watch/b; rm /files/kept/watch/c');
    expect(await names()).toEqual(['watch/a unchecked', 'watch/b unchecked', 'watch/c missing']);
    const checked = async (refs?: string[]) => {
      const before = (await kept()).lastCheck?.at;
      await does('POST', '/api/kept/verify', { refs });
      return waitFor(async () => [(await kept()).lastCheck].find((check) => check && check.at !== before));
    };
    expect(await checked(['watch/a'])).toMatchObject({ checked: 1, changed: 0, missing: 0 });
    expect(await names()).toEqual(['watch/a ok', 'watch/b unchecked', 'watch/c missing']);
    expect(await checked()).toMatchObject({ checked: 3, changed: 1, missing: 1 });
    expect(await names()).toEqual(['watch/a ok', 'watch/b changed', 'watch/c missing']);

    const removed = await does('POST', '/api/kept/remove', { refs: ['watch/b', 'watch/c', 'watch/never'] });
    expect(removed).toEqual({ removed: ['watch/b', 'watch/c'], failed: [{ ref: 'watch/never', message: 'not kept' }] });
    expect(await names()).toEqual(['watch/a ok']);
    expect((await script('watch', 'board file keep /files/b'))[0]).toMatch(/^0 Kept/);
  });

  test('are in order after a start, whatever was cut off', async () => {
    await workspace.sh('echo a > /files/a');
    await script('watch', 'board file keep /files/a');
    await workspace.stop();
    await workspace.start();
    await workspace.asRoot(`cd /files/kept; echo half > .incoming/half; mkdir -p old; echo restored > old/run.fit; chown -R runner:files old .incoming/half`);
    expect(await kept()).toMatchObject({ total: 1, unrecorded: 1 });
    await workspace.stop();
    await workspace.start();
    await waitFor(async () => (await kept()).total === 2);
    expect(await names()).toEqual(['old/run.fit unchecked', 'watch/a unchecked']);
    expect((await kept()).files[0]).toMatchObject({ bytes: 9, sha256: sha256('restored\n') });
    expect(await workspace.asRoot('ls -A /files/kept/.incoming')).toBe('');
  });

  test('take no more than the room that is left', async () => {
    await workspace.stop();
    workspace.settings.BOARD_ALLOWANCE = '3m';
    await workspace.start();
    // As long as its size, though it takes nothing itself.
    await workspace.sh('truncate -s 5000000 /files/large; head -c 2000000 /dev/zero > /files/first; echo x > /files/small');
    const [large, first, second] = await script('watch', 'board file keep /files/large', 'board file keep /files/first', 'board file keep /files/first --name second');
    expect(large).toMatch(/^1 board: the file has 5000000 bytes; at most \d+ can be kept now$/);
    expect(first).toMatch(/^0 Kept/);
    expect(second).toMatch(/^1 board: (the file has 2000000 bytes; at most \d+ can be kept now|Your space is full)/);
    expect((await kept()).files).toHaveLength(1);
  });
});
