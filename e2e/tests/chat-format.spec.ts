// Formatting of answers, end to end: an answer streamed in pieces is formatted
// as it arrives and ends with a list, a code block with a copy button and a table that scrolls inside
// its bubble; markup in an answer stays text and never runs; the user's own message stays as typed.

import type { AgentState, FakeRunner, Trigger } from '../support/fake-runner.ts';
import { expect, test } from '../support/server.ts';

const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

const PIECES = [
  'Here is **your day**:\n\n',
  '- Dentist at 10:00\n',
  '- Call [the bank](https://bank.example/contact)\n',
  '- <script>window.__ran = true</script> <img src=x onerror="window.__ran = true">\n\n',
  '```sh\nbin/board now set weather --until +2h\n```\n\n',
  '| Widget | Last change | Shared with | Refresh | Notes for a long column that makes the table wide |\n',
  '|---|---|---|---|---|\n',
  '| Weather | 10:02 | Family, everyone on this server | every 15 minutes | A long note that needs room |\n',
];

function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
}

test('a streamed answer ends up formatted, and markup in it stays text and never runs', async ({ world }) => {
  const middle = gate();
  const { page, runner } = await world.user('fmt', {
    name: 'Ada Example',
    onRun: async (run: Trigger & { run: string }, r: FakeRunner) => {
      for (const [index, text] of PIECES.entries()) {
        await r.runEvents(run.run, [{ type: 'text', text }]);
        if (index === 2) await middle.wait;
      }
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: PIECES.join(''), error: null, commit: null, model: 'claude-opus' }]);
    },
  });
  await runner.connect();
  await runner.reportAgents({ claude: agent });
  await page.goto('/');
  await page.getByRole('button', { name: 'Account: Ada Example' }).waitFor();
  const active = await page.request.fetch('/api/agents/active', {
    method: 'PUT',
    headers: { origin: new URL(page.url()).origin, 'content-type': 'application/json' },
    data: JSON.stringify({ agent: 'claude' }),
  });
  expect(active.status()).toBe(200);

  await page.getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  const input = page.getByLabel('Message to the assistant');
  await input.fill('What is **on** today? <b>now</b>');
  await input.press('Enter');

  // While it is being written: already formatted, a list of two so far.
  const live = panel.locator('.chat-live .chat-bubble');
  await expect(live.locator('strong')).toHaveText('your day');
  await expect(live.locator('ul > li')).toHaveCount(2);
  middle.open();

  // The final answer.
  const answer = panel.locator('.chat-msg[data-role="agent"] .chat-bubble');
  await expect(answer.locator('ul > li')).toHaveCount(3);
  await expect(answer.locator('ul > li').nth(2)).toHaveText('<script>window.__ran = true</script> <img src=x onerror="window.__ran = true">');
  await expect(panel.locator('script, img')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __ran?: boolean }).__ran)).toBeUndefined();

  // A link opens in a new tab, without opener or referrer, and shows its host.
  const link = answer.getByRole('link', { name: /the bank/ });
  await expect(link).toHaveAttribute('href', 'https://bank.example/contact');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(link.locator('.md-host')).toHaveText('bank.example');

  // A code block with its copy button.
  const code = answer.locator('.md-codeblock');
  await expect(code.locator('.md-lang')).toHaveText('sh');
  await expect(code.locator('pre')).toHaveText('bin/board now set weather --until +2h');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  // "Copied" shows for 1.5 s, which a slow machine's looks can miss between them: every name the
  // button is given is written down as it is given, and read afterwards.
  const copy = code.locator('.md-copy');
  await copy.evaluate((button) => {
    const names: string[] = [];
    (window as unknown as { __copyNames: string[] }).__copyNames = names;
    new MutationObserver(() => names.push(`${button.getAttribute('aria-label')}: ${button.textContent}`)).observe(button, { attributes: true, characterData: true, childList: true, subtree: true });
  });
  await expect(copy).toHaveAccessibleName('Copy code');
  await copy.click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __copyNames: string[] }).__copyNames)).toContain('Copied: Copied');
  await expect(copy).toHaveAccessibleName('Copy code');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('bin/board now set weather --until +2h');

  // A table that is wider than the answer scrolls inside it; the answer keeps to the panel.
  const table = answer.locator('.md-table');
  await expect(table.locator('th')).toHaveCount(5);
  expect(await table.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  const bubble = (await answer.boundingBox())!;
  const box = (await panel.boundingBox())!;
  expect(bubble.width).toBeLessThanOrEqual(box.width);
  await expect(panel.locator('.chat-msg[data-role="agent"] .chat-model')).toHaveText('claude-opus');

  // The user's own message is as typed.
  await expect(panel.locator('.chat-msg[data-role="user"] .chat-bubble')).toHaveText('What is **on** today? <b>now</b>');
  await expect(panel.locator('.chat-msg[data-role="user"] strong, .chat-msg[data-role="user"] b')).toHaveCount(0);
});

const BLOCKS = [
  'First paragraph.',
  '',
  'Second paragraph.',
  '',
  '- one',
  '- two',
  '',
  'After the list.',
  '',
  '> Quoted first.',
  '>',
  '> Quoted second.',
  '',
  'After the quote.',
  '',
  '```sh',
  'echo hello',
  '```',
  '',
  'After the code.',
  '',
  '| A | B |',
  '|---|---|',
  '| 1 | 2 |',
  '',
  'After the table.',
  '',
  '## A heading',
  '',
  'Under the heading.',
  '',
  '- First paragraph of an item.',
  '',
  '  Second paragraph of the item.',
].join('\n');

test('the blocks of an answer stand apart: 8 px above a paragraph after a paragraph, a list, a quote, a code block or a table, and above a quote; none under a heading or above the first', async ({ world }) => {
  const { page, runner } = await world.user('gap', {
    name: 'Ada Example',
    onRun: async (run: Trigger & { run: string }, r: FakeRunner) => {
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: BLOCKS, error: null, commit: null }]);
    },
  });
  await runner.connect();
  await runner.reportAgents({ claude: agent });
  await page.goto('/');
  await page.getByRole('button', { name: 'Account: Ada Example' }).waitFor();
  const active = await page.request.fetch('/api/agents/active', {
    method: 'PUT',
    headers: { origin: new URL(page.url()).origin, 'content-type': 'application/json' },
    data: JSON.stringify({ agent: 'claude' }),
  });
  expect(active.status()).toBe(200);
  await page.getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  const input = page.getByLabel('Message to the assistant');
  await input.fill('Show me the blocks');
  await input.press('Enter');
  const md = panel.locator('.chat-msg[data-role="agent"] .chat-bubble .md');
  await expect(md.locator('.md-table')).toHaveCount(1);

  // Each child's distance from the one before it, or from the top of its parent's content.
  const gaps = (selector: string) =>
    md.evaluate((root, selector) => {
      const parent = selector === '.md' ? root : root.querySelector(selector)!;
      const style = getComputedStyle(parent);
      let above = parent.getBoundingClientRect().top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop);
      let before = 'top';
      return [...parent.children].map((child) => {
        const box = child.getBoundingClientRect();
        const name = child.classList[0] ?? child.tagName.toLowerCase();
        const line = `${before} > ${name}: ${Math.round(box.top - above)}`;
        above = box.bottom;
        before = name;
        return line;
      });
    }, selector);

  expect(await gaps('.md')).toEqual([
    'top > md-p: 0',
    'md-p > md-p: 8',
    'md-p > md-list: 4',
    'md-list > md-p: 8',
    'md-p > md-quote: 8',
    'md-quote > md-p: 8',
    'md-p > md-codeblock: 8',
    'md-codeblock > md-p: 8',
    'md-p > md-table: 8',
    'md-table > md-p: 8',
    'md-p > md-h: 14',
    'md-h > md-p: 0',
    'md-p > md-list: 4',
  ]);
  expect(await gaps('.md-quote')).toEqual(['top > md-p: 0', 'md-p > md-p: 8']);
  expect(await gaps('.md-list:last-child > li')).toEqual(['top > md-p: 0', 'md-p > md-p: 8']);
});
