#!/usr/bin/env node
// Publishes a widget folder, a widget's data or a site folder into an account of Tilee, as a source
// (docs/publishing.md). Node 18 or later, no dependencies but check.mjs beside it,
// which it runs first: what the hub would refuse is not sent.
//
//   node publish.mjs widget <folder> --name <widget> --version <word> [--data <file.json>]
//   node publish.mjs data <file.json> --name <widget>
//   node publish.mjs site <folder> --name <site> --version <word>
//
// From the environment: TILEE_URL, the hub's address (such as https://tilee.example.org), and
// TILEE_SOURCE_TOKEN, the source's token. The token is never taken from the command line, where
// other processes could see it, never printed, and sent only over https or to this computer itself.
//
// Exit code 0: published (200), or taken once the workspace is awake (202); 1: refused, with the
// hub's reasons; 2: the command was wrong, or the hub could not be reached.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSite, checkWidget, NAME_PATTERN, VERSION_PATTERN } from './check.mjs';

const TOKEN_PATTERN = /^bs_[A-Za-z0-9_-]{43}$/;

function fail(message, code = 2) {
  process.stderr.write(`${message}\n`);
  return code;
}

function option(args, name) {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

/** Every regular file of a site's folder but site.json, by its path inside it, in a fixed order. */
function siteFiles(folder) {
  const out = [];
  const walk = (dir, rel) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const at = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), at);
      else if (entry.isFile() && at !== 'site.json') out.push({ path: at, bytes: fs.readFileSync(path.join(dir, entry.name)) });
    }
  };
  walk(folder, '');
  return out;
}

/** The body of a site's publish: one line of JSON that names the files, then their bytes in that order. */
export function siteBody(folder, version) {
  const files = siteFiles(folder);
  const site = fs.readFileSync(path.join(folder, 'site.json'), 'utf8');
  const line = JSON.stringify({ version, site, files: files.map((f) => ({ path: f.path, size: f.bytes.length })) });
  return Buffer.concat([Buffer.from(`${line}\n`), ...files.map((f) => f.bytes)]);
}

/** The body of a widget's publish. */
export function widgetBody(folder, version, dataFile) {
  const files = {};
  for (const name of ['index.html', 'widget.json']) files[name] = fs.readFileSync(path.join(folder, name), 'utf8');
  const body = { files, version };
  if (dataFile !== undefined) body.data = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  return Buffer.from(JSON.stringify(body));
}

async function main(argv) {
  const [kind, target, ...rest] = argv;
  const name = option(rest, '--name');
  const version = option(rest, '--version');
  const data = option(rest, '--data');
  const hub = (process.env.TILEE_URL ?? '').replace(/\/+$/, '');
  const token = process.env.TILEE_SOURCE_TOKEN ?? '';
  if (!['widget', 'data', 'site'].includes(kind) || !target) return fail('usage: node publish.mjs widget <folder> --name <widget> --version <word> [--data <file.json>] | data <file.json> --name <widget> | site <folder> --name <site> --version <word>');
  if (!name || !NAME_PATTERN.test(name)) return fail('--name is the widget\'s or the site\'s name: lowercase letters, digits and hyphens, at most 40 characters');
  if (kind !== 'data' && (!version || !VERSION_PATTERN.test(version))) return fail('--version is your word for this state, such as a commit: letters, digits and . _ + : @ / -, at most 80, starting with a letter or a digit');
  if (!/^https?:\/\/[^/]+$/.test(hub)) return fail('TILEE_URL is the hub\'s address, such as https://tilee.example.org');
  // The token goes over https only, or to this computer itself.
  if (!/^https:\/\//i.test(hub) && !/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(hub)) return fail('TILEE_URL must be an https address: the token is sent over https only, or to this computer itself (http://localhost)');
  if (!TOKEN_PATTERN.test(token)) return fail('TILEE_SOURCE_TOKEN is the source\'s token: bs_ and 43 more characters');

  let route;
  let body;
  let type = 'application/json';
  if (kind === 'widget') {
    const checked = checkWidget(target);
    if (!checked.ok) {
      for (const p of checked.problems) process.stderr.write(`${p.file}${p.line ? `:${p.line}` : ''}  ${p.message} (${p.reason})\n`);
      return fail(`not sent: the hub would refuse ${target}`, 1);
    }
    route = `/api/publish/widgets/${name}`;
    body = widgetBody(target, version, data);
  } else if (kind === 'site') {
    const checked = checkSite(target);
    if (!checked.ok) {
      for (const p of checked.problems) process.stderr.write(`${p.file}  ${p.message} (${p.reason})\n`);
      return fail(`not sent: the hub would refuse ${target}`, 1);
    }
    route = `/api/publish/sites/${name}`;
    body = siteBody(target, version);
    type = 'application/octet-stream';
  } else {
    route = `/api/publish/widgets/${name}/data`;
    body = Buffer.from(JSON.stringify(JSON.parse(fs.readFileSync(target, 'utf8'))));
  }

  let res;
  try {
    res = await fetch(`${hub}${route}`, { method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-type': type }, body, signal: AbortSignal.timeout(15 * 60_000) });
  } catch (error) {
    return fail(`the hub could not be reached: ${error.cause?.code ?? error.message}`);
  }
  const text = await res.text();
  if (res.status === 200 || res.status === 202 || res.status === 204) {
    process.stdout.write(`${res.status} ${text || '(stored)'}\n`);
    return 0;
  }
  let answer = null;
  try {
    answer = JSON.parse(text);
  } catch {
    answer = null;
  }
  const error = answer?.error;
  process.stderr.write(`${res.status} ${error?.code ?? ''}: ${error?.message ?? text.slice(0, 500)}\n`);
  for (const p of answer?.problems ?? []) process.stderr.write(`  ${p.file}${p.line ? `:${p.line}` : ''}  ${p.message} (${p.reason})\n`);
  const retry = res.headers.get('retry-after');
  if (retry) process.stderr.write(`  try again in ${retry} seconds\n`);
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
