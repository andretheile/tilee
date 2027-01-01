// Apps with access in the browser, on a hub with MCP on: an app registered as Claude does it (a
// public client at the hub's registration endpoint, returning to claude.ai), and its sign-in page
// at /oauth/authorize. Signed out, the page signs in in place and then asks; it shows the app's name
// as unconfirmed and where the person goes back to, with the rights it asked for ticked and reading
// fixed on; a wrong password is refused there; Allow leaves for the app's claude.ai address with the
// code, the state and the issuer (the navigation is caught, claude.ai is never reached). A request
// that waits comes back once after a sign-in that lands on the board. "Not now" leads to the board
// and sends nothing; "Don't allow" goes back with access_denied. An app the server does not know is
// shown, never followed. Settings, Apps with access lists the app, once its server redeemed the
// code, with its rights, and removes it.
// And the page in German, at a phone's width. On a hub with MCP unset, /oauth/authorize is an address
// the page does not know: signed in it shows the board, signed out the sign-in page, and nothing is
// kept for after a sign-in.

import { createHash, randomBytes } from 'node:crypto';
import type { Page } from '@playwright/test';
import { startServerHub, type ServerHub } from '../support/hub.ts';
import { boardFiles, createAccount, expect, signIn, test as base, uniqueHandle, PASSWORD, type World } from '../support/server.ts';
import { G } from '../support/german.ts';

const test = base.extend<object, { server: ServerHub }>({
  server: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const { hub, stop } = await startServerHub({ MCP: 'on' });
      await use(hub);
      await stop();
    },
    { scope: 'worker' },
  ],
});

// Each test goes through a sign-in, the consent page and the app's address.
test.describe.configure({ timeout: 90_000 });

/** Where Claude's sign-in returns to. */
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

/** A new account with a committed board, signed out: no page yet. */
async function account(world: World, server: ServerHub): Promise<string> {
  const handle = uniqueHandle('app');
  await createAccount(server, handle);
  await world.runner(handle).commit('Initial board', boardFiles(1));
  return handle;
}

/** Registers an app as Claude does when no metadata document is used: a public client. */
async function registerApp(server: ServerHub, name = 'Claude'): Promise<string> {
  const res = await fetch(`${server.url}/api/oauth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: name, redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }),
  });
  expect(res.status, await res.clone().text()).toBe(201);
  const { client_id } = (await res.json()) as { client_id: string };
  return client_id;
}

/** The address an app opens: its request, with a fresh state and challenge (and the challenge's verifier). */
function authorizeAddress(server: ServerHub, client: string, scope = 'board:read board:write'): { path: string; state: string; verifier: string } {
  const state = randomBytes(12).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: client,
    redirect_uri: CALLBACK,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    scope,
    resource: `${server.url}/api/mcp`,
  });
  return { path: `/oauth/authorize?${query}`, state, verifier };
}

/**
 * What the app's server does with the code it got back: the token endpoint makes the grant (Allow
 * alone makes only the code, and Settings lists grants).
 */
async function redeem(server: ServerHub, client: string, back: URL, verifier: string): Promise<void> {
  const res = await fetch(`${server.url}/api/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: back.searchParams.get('code') ?? '', code_verifier: verifier, client_id: client, redirect_uri: CALLBACK, resource: `${server.url}/api/mcp` }).toString(),
  });
  expect(res.status, await res.clone().text()).toBe(200);
}

/** claude.ai is never reached: a navigation there gets a small page of the test's own. */
async function catchTheApp(page: Page): Promise<void> {
  await page.route('https://claude.ai/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Back at the app</title><p>Back at the app</p>' }));
}

/** The address the page left for, once it is there. */
async function arrivedAtApp(page: Page): Promise<URL> {
  await page.waitForURL((url) => url.href.startsWith(`${CALLBACK}?`));
  return new URL(page.url());
}

test('signed out, the page signs in in place, shows the app and where it returns, refuses a wrong password, and Allow returns to the app with the code, the state and the issuer', async ({ world, server }) => {
  const handle = await account(world, server);
  const client = await registerApp(server);
  const { path, state } = authorizeAddress(server, client);
  const page = await world.anonymous();
  await catchTheApp(page);

  await page.goto(path);
  await page.getByLabel('Handle').fill(handle);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Let Claude use your board?' })).toBeVisible();
  // A registered app named itself; the page says that nothing confirms the name.
  await expect(page.getByTestId('authorize-name')).toContainText('Claude');
  await expect(page.getByTestId('authorize-name')).toContainText('It gave this name itself: nothing confirms it.');
  await expect(page.getByTestId('authorize-name')).not.toHaveAttribute('data-confirmed', '');
  await expect(page.getByTestId('authorize-returns')).toContainText('claude.ai');
  await expect(page.getByTestId('authorize-warning')).toContainText('Go on only if you just started this yourself');

  // Reading is fixed on; what the app asked for is ticked, and a right it did not ask for is not offered.
  const read = page.getByRole('checkbox', { name: /^Read your tiles/ });
  const write = page.getByRole('checkbox', { name: /^Change the data of your tiles/ });
  const assistant = page.getByRole('checkbox', { name: /^Send messages to your assistant/ });
  await expect(read).toBeChecked();
  await expect(read).toBeDisabled();
  await expect(write).toBeChecked();
  await expect(assistant).toHaveCount(0);

  // A wrong password: said on the page, which stays, signed in.
  await page.getByLabel('Current password').fill('not the password at all');
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.getByTestId('authorize-error')).toHaveText('The password is wrong.');
  expect(new URL(page.url()).pathname).toBe('/oauth/authorize');

  await page.getByLabel('Current password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  const back = await arrivedAtApp(page);
  expect(back.searchParams.get('code')).toMatch(/^bmc_/);
  expect(back.searchParams.get('state')).toBe(state);
  expect(back.searchParams.get('iss')).toBe(server.url);
  expect(back.searchParams.get('error')).toBeNull();
});

test('a request that waits comes back once after a sign-in that lands on the board', async ({ world, server }) => {
  const handle = await account(world, server);
  const client = await registerApp(server);
  const { path } = authorizeAddress(server, client);
  const page = await world.anonymous();
  // The sign-in page keeps the request; a sign-in elsewhere (as through another service) lands on /.
  await page.goto(path);
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await page.waitForFunction(() => sessionStorage.getItem('board-authorization') !== null);
  await signIn(page.context(), server, handle);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Let Claude use your board?' })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/oauth/authorize');
  // Once only: the board at / afterwards.
  await page.goto('/');
  await expect(page.getByRole('button', { name: `Account: ${handle}` })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/');
});

test('Not now leads to the board and sends nothing; Don’t allow returns to the app with access_denied', async ({ world, server }) => {
  const handle = await account(world, server);
  const client = await registerApp(server);
  const page = await world.page(handle);
  await catchTheApp(page);
  const sent: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/oauth/') && request.method() !== 'GET') sent.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });

  await page.goto(authorizeAddress(server, client).path);
  await expect(page.getByRole('heading', { name: 'Let Claude use your board?' })).toBeVisible();
  await page.getByRole('button', { name: 'Not now', exact: true }).click();
  await expect(page.getByRole('button', { name: `Account: ${handle}` })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/');
  expect(sent).toEqual([]);
  // Put aside, it does not come back.
  await page.reload();
  await expect(page.getByRole('button', { name: `Account: ${handle}` })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/');

  const { path, state } = authorizeAddress(server, client);
  await page.goto(path);
  await page.getByRole('button', { name: 'Don’t allow', exact: true }).click();
  const back = await arrivedAtApp(page);
  expect(back.searchParams.get('error')).toBe('access_denied');
  expect(back.searchParams.get('state')).toBe(state);
  expect(back.searchParams.get('iss')).toBe(server.url);
  expect(back.searchParams.get('code')).toBeNull();
  expect(sent).toEqual(['POST /api/oauth/authorization']);
});

test('an app the server does not know is shown, and the page offers no way to it', async ({ world, server }) => {
  const handle = await account(world, server);
  const page = await world.page(handle);
  await page.goto(authorizeAddress(server, 'mc_nobodyregisteredthis').path);
  await expect(page.getByTestId('authorize-problem')).toHaveText('This server doesn’t know this app: it didn’t register here, or its address names no app.');
  await expect(page.getByRole('button', { name: 'Back to the app' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to the board' }).click();
  await expect(page.getByRole('button', { name: `Account: ${handle}` })).toBeVisible();
});

test('Settings, Apps with access: the address to copy, the app with its rights and times, and removing its access', async ({ world, server }) => {
  const handle = await account(world, server);
  const client = await registerApp(server);
  const page = await world.page(handle);
  await catchTheApp(page);
  const { path, verifier } = authorizeAddress(server, client);
  await page.goto(path);
  await page.getByLabel('Current password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await redeem(server, client, await arrivedAtApp(page), verifier);

  await page.goto('/settings/apps-with-access');
  const settings = page.getByTestId('app-settings');
  await expect(settings).toBeVisible();
  await expect(page.getByRole('dialog').locator('nav.settings-nav').getByRole('link', { name: 'Apps with access', exact: true })).toBeFocused();
  await expect(settings.getByTestId('app-address')).toHaveValue(`${server.url}/api/mcp`);
  const grant = settings.getByTestId('app-grant');
  await expect(grant).toHaveCount(1);
  await expect(grant).toContainText('Claude');
  await expect(grant).toContainText('Returns to claude.ai');
  await expect(grant).toContainText('May: Read, Change');
  await expect(grant).toContainText('Not used yet');

  await grant.getByRole('button', { name: 'Remove access' }).click();
  await grant.getByRole('group').getByRole('button', { name: 'Remove access' }).click();
  await expect(settings.getByRole('heading', { name: 'Your board’s address for apps' })).toBeVisible();
  await expect(grant).toHaveCount(0);
  // Gone at the hub too.
  const left = await page.evaluate(async () => (await (await fetch('/api/oauth/grants', { headers: { Accept: 'application/json' } })).json()) as { grants: unknown[] });
  expect(left.grants).toEqual([]);
});

test('the page in German, at a phone’s width: every word from the catalog, nothing wider than the screen', async ({ world, server }) => {
  const handle = await account(world, server);
  const client = await registerApp(server);
  const page = await world.page(handle, { width: 390, height: 844 });
  expect((await page.request.put('/api/me', { headers: { origin: server.url, 'content-type': 'application/json' }, data: { language: 'de' } })).status()).toBe(200);
  await page.goto(authorizeAddress(server, client, 'board:read board:write board:assistant').path);

  await expect(page.getByRole('heading', { name: G('Let {app} use your board?', { app: 'Claude' }) })).toBeVisible();
  await expect(page.getByTestId('authorize-name')).toContainText(G('It gave this name itself: nothing confirms it.'));
  await expect(page.getByRole('checkbox', { name: new RegExp(`^${G('Send messages to your assistant and read its answers')}`) })).toBeChecked();
  await expect(page.getByTestId('authorize-warning')).toContainText(G('Settings, {entry}', { entry: G('Apps with access') }));
  for (const name of ['Allow', 'Don’t allow', 'Not now']) await expect(page.getByRole('button', { name: G(name), exact: true })).toBeVisible();
  await expect(page.getByLabel(G('Current password'))).toBeVisible();
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(wide).toBeLessThanOrEqual(0);
  // Each answer is a whole row a finger can reach.
  const allow = await page.getByRole('button', { name: G('Allow'), exact: true }).boundingBox();
  expect(allow?.height ?? 0).toBeGreaterThanOrEqual(44);
});

/** Opens `path` and waits for the hub's answer whether it lets apps in. */
async function openKnowingOptions(page: Page, path: string): Promise<void> {
  const options = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/signin/options');
  await page.goto(path);
  await options;
}

base('on a hub with MCP unset, /oauth/authorize is an address the page does not know, and a sign-in lands on the board', async ({ world, server }) => {
  const handle = await account(world, server);
  const path = '/oauth/authorize?response_type=code&client_id=mc_nobodyregisteredthis&state=s';
  const page = await world.page(handle);
  // Signed in: the board, as at any address the page does not know.
  for (const address of ['/no/such/address', path]) {
    await openKnowingOptions(page, address);
    await expect(page.getByRole('button', { name: `Account: ${handle}` })).toBeVisible();
    await expect(page.getByText('Something went wrong')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: /use your board\?$/ })).toHaveCount(0);
  }
  expect(new URL(page.url()).pathname).toBe('/oauth/authorize');
  expect(await page.evaluate(() => sessionStorage.getItem('board-authorization'))).toBeNull();

  // Signed out: the sign-in page; nothing is kept, and a sign-in that lands on / stays on the board.
  const anonymous = await world.anonymous();
  await openKnowingOptions(anonymous, path);
  await expect(anonymous.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  expect(await anonymous.evaluate(() => sessionStorage.getItem('board-authorization'))).toBeNull();
  await signIn(anonymous.context(), server, handle);
  await openKnowingOptions(anonymous, '/');
  await expect(anonymous.getByRole('button', { name: `Account: ${handle}` })).toBeVisible();
  expect(new URL(anonymous.url()).pathname).toBe('/');
});
