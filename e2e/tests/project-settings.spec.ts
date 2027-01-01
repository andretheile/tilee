// A project's settings on the page: the part "Settings" of a project's card under Settings, Projects.
// Before the workspace has read the package's contract, the part says so; then one row per setting,
// each field kind, the package's words marked as its own, the account's time zone and language as a
// line with the way to where they are changed, the consent switch in a block of its own with the
// platform's sentence, "More settings" folded, one Save. A value that does not fit is refused with its
// sentence under its field and nothing saved. An update that sends a value back says so under the
// setting and, once, on the card. The tile's menu opens the card. German; a phone's width. What the
// assistant proposes in a chat stands under its answer and first on the project's card: Set makes it
// the person's own value, Not now puts it away.
//
// With SHOTS_DIR set, the tests leave pictures there (desktop and 390 px wide).

import { createHash } from 'node:crypto';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import type { FakeRunner, Trigger } from '../support/fake-runner.ts';
import { apiCall, boardFiles, claudeReady, expect, pinned, test, type World } from '../support/server.ts';
import { openChat, sideways } from '../support/page.ts';
import type { ServerHub } from '../support/hub.ts';
import { G } from '../support/german.ts';
import { noticeOf, openNotices, tileMenuEntry } from '../support/menu.ts';

const SHOTS = process.env.SHOTS_DIR;
/** A picture of `target` whole: the window tall, and the settings' dialog for the moment as tall as it. */
async function shot(target: Locator, name: string) {
  if (!SHOTS) return;
  const page = target.page();
  const size = page.viewportSize();
  await page.setViewportSize({ width: size?.width ?? 1280, height: 2400 });
  const style = await page.addStyleTag({ content: '.settings-dialog { max-height: none !important; } .settings-shell { height: auto !important; } .settings-content { overflow: visible !important; }' });
  await target.screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled' });
  await style.evaluate((element) => (element as Element).remove());
  if (size) await page.setViewportSize(size);
}

const H = (c: string) => c.repeat(64);
const LOCK1 = `coach-tool==1.0.0 --hash=sha256:${H('a')}\n`;
const LOCK2 = `coach-tool==1.1.0 --hash=sha256:${H('b')}\n`;
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

const SPORTS = [
  { value: 'run', label: { en: 'Running', de: 'Laufen' } },
  { value: 'ride', label: { en: 'Cycling', de: 'Radfahren' } },
  { value: 'swim', label: { en: 'Swimming', de: 'Schwimmen' } },
];
/** What version 1.0.0 of the package declares: every kind of field. */
const DECLARED1 = {
  no_dotenv_env: 'COACH_NO_DOTENV',
  optional: [
    { env: 'COACH_TZ', type: 'iana_timezone', default: 'UTC', label: { en: 'Time zone', de: 'Zeitzone' }, help: { en: "The athlete's time zone; decides the local today.", de: 'Die Zeitzone der Sportlerin; sie bestimmt das heutige Datum.' } },
    { env: 'COACH_LANGUAGE', type: 'language', default: 'en', label: { en: 'Language', de: 'Sprache' }, help: 'The language the coach speaks.' },
    { env: 'COACH_NAME', type: 'text', default: 'Ondrix', max_length: 40, label: { en: "Coach's name", de: 'Name des Coachs' }, help: { en: 'The name the coach uses for itself.', de: 'Der Name, mit dem sich der Coach nennt.' } },
    { env: 'COACH_HOME', type: 'text', label: { en: 'Where you usually train', de: 'Wo du meist trainierst' }, help: { en: 'A place name or lat,lon, for weather and routes.', de: 'Ein Ortsname oder Breite,Länge, für Wetter und Routen.' } },
    { env: 'COACH_SPORTS', type: 'choices', default: 'run', choices: SPORTS, label: { en: 'Sports', de: 'Sportarten' }, help: { en: 'The sports the coach coaches.', de: 'Die Sportarten, die der Coach betreut.' } },
    { env: 'COACH_SEX', type: 'choice', default: '', choices: [{ value: 'f', label: { en: 'Female', de: 'Weiblich' } }, { value: 'm', label: { en: 'Male', de: 'Männlich' } }], label: { en: 'Sex for training load', de: 'Geschlecht für die Trainingslast' } },
    { env: 'COACH_CYCLE', type: 'switch', default: false, consent: 'health', label: { en: 'Cycle and pregnancy data', de: 'Zyklus- und Schwangerschaftsdaten' }, help: { en: "Fetch and keep Garmin's cycle and pregnancy data.", de: 'Garmins Zyklus- und Schwangerschaftsdaten abrufen und speichern.' } },
    { env: 'COACH_PER_PASS', type: 'number', default: 10, min: 0, max: 50, advanced: true, label: { en: 'Feeds per pass', de: 'Feeds pro Durchgang' } },
  ],
};
/** Version 1.1.0: fewer feeds per pass allowed, and a new required goal. */
const DECLARED2 = {
  ...DECLARED1,
  optional: [...DECLARED1.optional.map((s) => (s.env === 'COACH_PER_PASS' ? { ...s, max: 15 } : s)), { env: 'COACH_GOAL', type: 'text', label: { en: 'Your goal', de: 'Dein Ziel' } }],
};

type Runner = Pick<FakeRunner, 'hubUrl' | 'token'>;
const call = (runner: Runner, method: string, url: string, body: unknown) =>
  fetch(`${runner.hubUrl}${url}`, { method, headers: { authorization: `Bearer ${runner.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** The project, as the builder asks and the person says yes; then the runner's word that it is installed. */
async function project(page: Page, server: ServerHub, runner: Runner, lock = LOCK1, kind: 'add' | 'update' = 'add') {
  const asked = await call(runner, 'POST', '/api/workspace/projects/requests', {
    kind,
    source: 'packages',
    name: 'coach_tool',
    package: 'coach-tool',
    lock,
    hosts: ['connect.example.org'],
    purpose: 'Coaching',
    ...(kind === 'update' ? { fromLock: sha(LOCK1) } : {}),
  });
  expect(asked.status).toBe(201);
  const { id } = (await asked.json()) as { id: string };
  expect(await apiCall(page, server, 'POST', `/api/projects/requests/${id}/approve`)).toBe(202);
  expect((await call(runner, 'POST', `/api/workspace/projects/requests/${id}/done`, { ok: true })).status).toBe(200);
}

/** The runner's reading of the package's contract for `lock`. */
async function reading(runner: Runner, lock: string, settings: unknown) {
  const res = await call(runner, 'PUT', '/api/workspace/projects/state', {
    projects: [{ name: 'coach_tool', state: 'ready', commit: null, lock: sha(lock), env: 'python', message: null, contract: { lock: sha(lock), found: true, problem: null, settings, settingsProblem: null, commands: null, commandsProblem: null } }],
  });
  expect(res.status).toBe(200);
}

/** A board with one tile that names the project. */
function files() {
  const base = boardFiles(1);
  return {
    ...base,
    'board.json': JSON.stringify({ version: 1, title: 'Training', pinned: [{ widget: 'coach', x: 0, y: 0, w: 6, h: 4 }] }),
    'widgets/coach/index.html': '<!doctype html><p id="page">Coach</p>',
    'widgets/coach/widget.json': JSON.stringify({ version: 1, title: 'Coach', size: { w: 6, h: 4 }, project: 'coach_tool' }),
  };
}

async function ready(world: World, server: ServerHub, prefix: string) {
  // The browser's own zone is the account's first one (the page sends it while the account has none):
  // named here, so that the machine's zone does not decide what the card shows.
  const user = await world.user(prefix, { name: 'Ada Example', files: () => files(), timezoneId: 'Europe/Berlin' });
  await user.runner.connect();
  await user.runner.reportSecrets(true);
  await user.page.goto('/');
  expect(await apiCall(user.page, server, 'PUT', '/api/me', { timezone: 'Europe/Berlin' })).toBe(200);
  return user;
}

const settingsDialog = (page: Page) => page.locator('dialog.settings-dialog');
const part = (page: Page) => settingsDialog(page).locator('.project-item[data-project="coach_tool"]').getByTestId('project-settings');
const row = (where: Locator, env: string) => where.locator(`[data-setting="${env}"]`);
const settingsOf = async (page: Page) => (await (await page.request.get('/api/projects/coach_tool/settings')).json()) as { savedAt: string | null; settings: Array<{ env: string; value: string; from: string }> };
const valueOf = async (page: Page, env: string) => (await settingsOf(page)).settings.find((s) => s.env === env);
const lists = (runner: FakeRunner) => runner.received.filter((t) => (t.type as string) === 'project-settings') as unknown as Array<{ projects: Array<{ name: string; values: Record<string, string> }> }>;

test('Settings, Projects: before the reading, then every kind of field set and saved; a refused value with nothing saved; the consent switch on and off; More settings; the account\'s values', async ({ world, server }) => {
  test.setTimeout(90_000);
  const { page, runner } = await ready(world, server, 'sets');
  await project(page, server, runner);
  await page.goto('/settings/projects');
  const settings = part(page);
  await expect(settings.getByRole('heading', { name: 'Settings' })).toBeVisible();
  await expect(settings.getByTestId('project-settings-state')).toHaveText('This project’s settings show once it is installed.');
  await expect(settings.getByRole('button', { name: 'Save' })).toHaveCount(0);

  await reading(runner, LOCK1, DECLARED1);
  const form = settings.getByTestId('project-settings-form');
  await expect(form).toBeVisible();
  // The package's words, marked as its own; a help sentence in quotes.
  await expect(form.locator('.project-settings-words')).toHaveText('The names and explanations of these settings are the package’s own words, as coach-tool 1.0.0 gives them.');
  await expect(row(form, 'COACH_NAME').locator('q')).toHaveText('The name the coach uses for itself.');
  // The account's zone and language: a line, no field, and the way to where each is changed.
  await expect(row(form, 'COACH_TZ').getByTestId('project-setting-account')).toContainText('Your account’s: Europe/Berlin');
  await expect(row(form, 'COACH_TZ').locator('input, select')).toHaveCount(0);
  await expect(row(form, 'COACH_LANGUAGE').getByTestId('project-setting-account')).toContainText('Your account’s: English');
  await expect(row(form, 'COACH_LANGUAGE').getByRole('link', { name: 'Change it in Settings, Your account, Language' })).toBeVisible();
  // The defaults; the required one not set yet.
  await expect(form.getByLabel("Coach's name")).toHaveValue('Ondrix');
  await expect(form.getByLabel('Where you usually train')).toHaveValue('');
  await expect(row(form, 'COACH_HOME')).toContainText('Not set yet: the project’s programs do not start until it is.');
  await expect(form.getByRole('group', { name: 'Sports' }).getByRole('checkbox', { name: 'Running' })).toBeChecked();
  await expect(form.getByLabel('Sex for training load')).toHaveValue('');
  await expect(form.getByLabel('Sex for training load').locator('option').first()).toHaveText('Not set');
  // The consent switch: a block of its own, off, with the platform's sentence under the package's.
  const consent = form.getByTestId('project-settings-consent');
  await expect(consent.getByRole('switch', { name: 'Cycle and pregnancy data' })).not.toBeChecked();
  await expect(consent).toContainText('This lets the project fetch and keep health data, a special kind of personal data. Your assistant can read what it keeps, so it reaches your model’s provider.');
  // "More settings", folded.
  await expect(form.getByLabel('Feeds per pass')).toBeHidden();
  await form.getByText('More settings').click();
  await expect(form.getByLabel('Feeds per pass')).toHaveValue('10');
  await expect(form).toContainText('Not saved yet: saving takes the values shown, the defaults too.');
  await shot(settings, 'settings3-card-desktop');
  await shot(consent, 'settings3-consent-desktop');

  // A value that does not fit: refused under its field, and nothing of the request is kept.
  await form.getByLabel("Coach's name").fill('Kai');
  await form.getByLabel('Feeds per pass').fill('51');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByRole('alert').filter({ hasText: 'Nothing was saved: a value does not fit its setting.' })).toBeVisible();
  await expect(row(form, 'COACH_PER_PASS').locator('.project-setting-problem')).toHaveText('At most 50.');
  // The required setting without a value: its sentence too.
  await expect(row(form, 'COACH_HOME').locator('.project-setting-problem')).toHaveText('Needs a value: the package needs it.');
  await expect(row(form, 'COACH_NAME').locator('.project-setting-problem')).toHaveCount(0);
  expect(await valueOf(page, 'COACH_NAME')).toMatchObject({ value: 'Ondrix', from: 'default' });
  expect((await settingsOf(page)).savedAt).toBeNull();
  await shot(settings, 'settings3-refused-desktop');

  // Every kind set, and saved together.
  await form.getByLabel('Feeds per pass').fill('20');
  await form.getByLabel('Where you usually train').fill('Lisbon');
  await form.getByRole('group', { name: 'Sports' }).getByRole('checkbox', { name: 'Cycling' }).check();
  await form.getByLabel('Sex for training load').selectOption('f');
  await consent.getByRole('switch', { name: 'Cycle and pregnancy data' }).check();
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByRole('status')).toHaveText('Saved.');
  await expect(row(form, 'COACH_PER_PASS').locator('.project-setting-problem')).toHaveCount(0);
  await expect(row(form, 'COACH_NAME').locator('.project-setting-change')).toHaveText(/^Set by you, /);
  await expect.poll(() => lists(runner).at(-1)?.projects[0]?.values).toEqual({ COACH_NAME: 'Kai', COACH_HOME: 'Lisbon', COACH_PER_PASS: '20', COACH_SPORTS: 'run,ride', COACH_SEX: 'f', COACH_CYCLE: 'true' });
  // Read again, the page shows what the hub keeps.
  await page.reload();
  await expect(part(page).getByLabel('Where you usually train')).toHaveValue('Lisbon');
  await expect(part(page).getByRole('group', { name: 'Sports' }).getByRole('checkbox', { name: 'Cycling' })).toBeChecked();
  // The consent switch off: no confirmation, saved.
  await part(page).getByRole('switch', { name: 'Cycle and pregnancy data' }).uncheck();
  await part(page).getByRole('button', { name: 'Save' }).click();
  await expect(part(page).getByRole('status')).toHaveText('Saved.');
  expect(await valueOf(page, 'COACH_CYCLE')).toMatchObject({ value: 'false', from: 'person' });

  // The way to the account's time zone.
  await row(part(page), 'COACH_TZ').getByRole('link', { name: 'Change it in Settings, Your account, Time zone' }).click();
  await expect(page).toHaveURL(/\/settings\/time-zone$/);
  await expect(settingsDialog(page)).toHaveAccessibleName('Your account');

  // A phone's width: nothing wider than the window.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/settings/projects');
  const narrow = part(page);
  await expect(narrow.getByTestId('project-settings-form')).toBeVisible();
  await narrow.getByText('More settings').click();
  expect(await narrow.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await shot(narrow, 'settings3-card-390');
  await shot(narrow.getByTestId('project-settings-consent'), 'settings3-consent-390');
});

test('an update that sends a value back: the line under the setting, the notice on the card once; a new required setting is missing', async ({ world, server }) => {
  test.setTimeout(90_000);
  const { page, runner } = await ready(world, server, 'reset');
  await project(page, server, runner);
  await reading(runner, LOCK1, DECLARED1);
  await page.goto('/settings/projects');
  const form = part(page).getByTestId('project-settings-form');
  await form.getByLabel('Where you usually train').fill('Lisbon');
  await form.getByText('More settings').click();
  await form.getByLabel('Feeds per pass').fill('40');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByRole('status')).toHaveText('Saved.');

  // Version 1.1.0 allows at most 15: the value goes back to the default, and a new required goal.
  await project(page, server, runner, LOCK2, 'update');
  await reading(runner, LOCK2, DECLARED2);
  const notice = part(page).getByTestId('project-settings-reset');
  await expect(notice).toHaveText(/An update put these settings back to their defaults, because coach-tool 1\.1\.0 changed them: Feeds per pass\./);
  await expect(row(form, 'COACH_PER_PASS').locator('.project-setting-change')).toHaveText('Back to the default: coach-tool 1.1.0 changed this setting.');
  await expect(row(form, 'COACH_GOAL')).toContainText('Not set yet: the project’s programs do not start until it is.');
  await shot(part(page), 'settings3-reset-desktop');
  await notice.getByRole('button', { name: 'Got it' }).click();
  await expect(notice).toHaveCount(0);
  await page.reload();
  await expect(part(page).getByTestId('project-settings-form')).toBeVisible();
  await expect(part(page).getByTestId('project-settings-reset')).toHaveCount(0);
  // The line under the setting stays.
  await part(page).getByText('More settings').click();
  await expect(row(part(page), 'COACH_PER_PASS').locator('.project-setting-change')).toHaveText('Back to the default: coach-tool 1.1.0 changed this setting.');
});

test('the tile\'s menu: "Settings of the project" once the package declares some; it opens Projects at the project\'s card', async ({ world, server }) => {
  const { page, runner } = await ready(world, server, 'menu');
  await project(page, server, runner);
  const tile = page.locator(pinned('coach'));
  await page.reload();
  await expect(await tileMenuEntry(tile, 'History')).toBeVisible();
  await expect(await tileMenuEntry(tile, 'Settings of the project')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await reading(runner, LOCK1, DECLARED1);
  await expect(await tileMenuEntry(tile, 'Settings of the project')).toBeVisible();
  await (await tileMenuEntry(tile, 'Settings of the project')).click();
  await expect(page).toHaveURL(/\/settings\/projects$/);
  await expect(part(page).getByRole('heading', { name: 'Settings' })).toBeFocused();
  await expect(part(page).getByTestId('project-settings-form')).toBeVisible();
});

test('in German: the page\'s words, the package\'s German labels, a refusal in German', async ({ world, server }) => {
  const { page, runner } = await ready(world, server, 'deu');
  await project(page, server, runner);
  await reading(runner, LOCK1, DECLARED1);
  await expect.poll(async () => ((await (await page.request.get(`${server.url}/api/me`)).json()) as { language: string | null }).language).toBe('en');
  expect(await apiCall(page, server, 'PUT', '/api/me', { language: 'de' })).toBe(200);
  await page.goto('/settings/projects');
  const settings = part(page);
  await expect(settings.getByRole('heading', { name: G('Settings') })).toBeVisible();
  const form = settings.getByTestId('project-settings-form');
  await expect(form.locator('.project-settings-words')).toHaveText(G('The names and explanations of these settings are the package’s own words, as {package} gives them.', { package: 'coach-tool 1.0.0' }));
  await expect(form.getByLabel('Name des Coachs')).toHaveValue('Ondrix');
  await expect(row(form, 'COACH_NAME').locator('q')).toHaveText('Der Name, mit dem sich der Coach nennt.');
  // A help in English only: shown in English.
  await expect(row(form, 'COACH_LANGUAGE').locator('q')).toHaveText('The language the coach speaks.');
  await expect(row(form, 'COACH_LANGUAGE').getByTestId('project-setting-account')).toContainText(G('Your account’s: {value}', { value: 'Deutsch' }));
  await expect(row(form, 'COACH_HOME')).toContainText(G('Not set yet: the project’s programs do not start until it is.'));
  await expect(form.getByLabel('Geschlecht für die Trainingslast').locator('option').first()).toHaveText(G('Not set'));
  await expect(form.getByTestId('project-settings-consent')).toContainText(G('This lets the project fetch and keep health data, a special kind of personal data. Your assistant can read what it keeps, so it reaches your model’s provider.'));
  await form.getByText(G('More settings')).click();
  await form.getByLabel('Feeds pro Durchgang').fill('51');
  await form.getByRole('button', { name: G('Save') }).click();
  await expect(form.getByRole('alert').filter({ hasText: G('Nothing was saved: a value does not fit its setting.') })).toBeVisible();
  await expect(row(form, 'COACH_PER_PASS').locator('.project-setting-problem')).toHaveText(G('At most {n}.', { n: '50' }));
  await shot(settings, 'settings3-card-german');
});

// ---------------------------------------------------------------- what a run proposes

/** A long place, more than the chat shows of a proposed value. */
const LONG_PLACE = 'Lisbon, on the river by the old tram depot where the long runs start, Portugal';

/** The assistant's run: proposes what the message asks for, as `bin/board project settings coach_tool --propose` does, and answers. */
async function proposing(run: Trigger & { run: string }, r: FakeRunner) {
  const prompt = String(run.prompt ?? '');
  const pair = prompt.includes('Kai') ? { name: 'COACH_NAME', value: 'Kai' } : { name: 'COACH_HOME', value: LONG_PLACE };
  const made = await r.asAgent(run, 'POST', '/api/workspace/projects/coach_tool/settings/proposals', pair);
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  await r.runEvents(run.run, [{ type: 'end', ok: true, text: 'I suggested it; set it below if you like.', error: null, commit: null }]);
}

async function proposingReady(world: World, server: ServerHub, prefix: string) {
  const user = await claudeReady(world, prefix, { files: () => files(), onRun: proposing });
  await project(user.page, server, user.runner);
  await reading(user.runner, LOCK1, DECLARED1);
  return user;
}

async function say(page: Page, text: string) {
  const input = page.getByLabel('Message to the assistant');
  await input.fill(text);
  await input.press('Enter');
}

const settingsOfFull = async (page: Page) => (await (await page.request.get('/api/projects/coach_tool/settings')).json()) as { savedAt: string | null; proposals: unknown[]; settings: Array<{ env: string; value: string; from: string; change: { how: string } | null }> };

test('the assistant proposes: a card under its answer and first on the project\'s card; Set makes it the person\'s own value, Not now puts it away', async ({ world, server }) => {
  test.setTimeout(90_000);
  const { page } = await proposingReady(world, server, 'prop');
  const panel = await openChat(page);
  await say(page, 'Call me coach Kai');
  // The setting's name in quotes, the project by its package, never by its name in the workspace.
  const card = panel.getByRole('group', { name: "The assistant suggests a value for “Coach's name”" });
  await expect(card).toHaveText(/The assistant suggests for “Coach's name” of coach-tool: Ondrix → Kai/);
  await expect(card.locator('.setting-proposal-value')).toHaveText('Kai');
  await shot(panel, 'settings4-chat-desktop');
  // The notice says it in the same words.
  const waiting = noticeOf(await openNotices(page), 'setting-proposal');
  await expect(waiting.locator('.notice-title')).toHaveText('The assistant suggests a value for “Coach\'s name”');
  await expect(waiting.locator('.notice-sentence')).toHaveText('A setting of the project coach-tool. Nothing changes until you set it.');
  // Escape closes the notices only: the chat beside them stays open, the card is still there.
  await page.keyboard.press('Escape');
  await expect(panel).toBeVisible();
  // Nothing is set before the press.
  expect((await settingsOfFull(page)).settings.find((s) => s.env === 'COACH_NAME')).toMatchObject({ value: 'Ondrix', from: 'default' });
  await card.getByRole('button', { name: 'Set' }).click();
  await expect(card).toHaveCount(0);
  const named = (await settingsOfFull(page)).settings.find((s) => s.env === 'COACH_NAME');
  expect(named).toMatchObject({ value: 'Kai', from: 'person', change: { how: 'proposal:assistant' } });
  // Setting one value is not saving the form.
  expect((await settingsOfFull(page)).savedAt).toBeNull();

  // A long value: cut under the answer, whole on the project's card.
  await say(page, 'I moved to Lisbon');
  const home = panel.getByRole('group', { name: 'The assistant suggests a value for “Where you usually train”' });
  await expect(home).toContainText('not set →');
  const cut = await home.locator('.setting-proposal-value').textContent();
  expect(cut?.endsWith('…')).toBe(true);
  expect([...(cut ?? '')].length).toBe(60);
  await page.goto('/settings/projects');
  await expect(settingsDialog(page).locator('.project-item[data-project="coach_tool"] .project-item-head strong')).toHaveText('coach-tool');
  const proposals = part(page).getByTestId('project-proposals');
  await expect(proposals.locator('.setting-proposal-value')).toHaveText(LONG_PLACE);
  // First on the card, above the form.
  expect(await part(page).evaluate((el) => {
    const first = el.querySelector('[data-testid="project-proposals"]');
    const form = el.querySelector('[data-testid="project-settings-form"]');
    return Boolean(first && form && first.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING);
  })).toBe(true);
  // The line of the value that was set from a proposal.
  await expect(row(part(page), 'COACH_NAME').locator('.project-setting-change')).toHaveText(/^Suggested by the assistant, set by you, /);
  await shot(part(page), 'settings4-projects-desktop');
  await proposals.getByRole('button', { name: 'Not now' }).click();
  await expect(part(page).getByTestId('project-proposals')).toHaveCount(0);
  expect(await settingsOfFull(page)).toMatchObject({ proposals: [] });
  expect((await settingsOfFull(page)).settings.find((s) => s.env === 'COACH_HOME')).toMatchObject({ value: '', from: null });
});

test('a proposal in German, and under the answer at a phone\'s width', async ({ world, server }) => {
  test.setTimeout(90_000);
  const { page } = await proposingReady(world, server, 'prde');
  expect(await apiCall(page, server, 'PUT', '/api/me', { language: 'de' })).toBe(200);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByRole('button', { name: G('Chat') }).click();
  const panel = page.getByRole('complementary', { name: G('Chat') });
  const input = page.getByLabel(G('Message to the assistant'));
  await input.fill('Nenn mich Coach Kai');
  await input.press('Enter');
  const card = panel.getByRole('group', { name: G('The assistant suggests a value for “{setting}”', { setting: 'Name des Coachs' }) });
  await expect(card).toHaveText(new RegExp(G('The assistant suggests for “{setting}” of {project}: {old} → {new}', { setting: 'Name des Coachs', project: 'coach-tool', old: 'Ondrix', new: 'Kai' })));
  await expect(card.getByRole('button', { name: G('Not now') })).toBeVisible();
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await shot(panel, 'settings4-chat-390-german');
  await card.getByRole('button', { name: G('Set') }).click();
  await expect(card).toHaveCount(0);
  expect((await settingsOfFull(page)).settings.find((s) => s.env === 'COACH_NAME')).toMatchObject({ value: 'Kai', change: { how: 'proposal:assistant' } });
});
