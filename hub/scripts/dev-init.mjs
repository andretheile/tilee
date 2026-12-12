#!/usr/bin/env node
// pnpm dev:init: creates the local workspace repo (dev-workspace/) from workspace-template/.
// Safe to run again: an existing workspace is left alone apart from .board/config.json and git init.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const template = path.join(repoRoot, 'workspace-template');
const target = path.resolve(process.env.WORKSPACE_DIR || path.join(repoRoot, 'dev-workspace'));
const port = process.env.PORT || '4400';
const hubUrl = (process.env.PUBLIC_ORIGIN || `http://localhost:${port}`).replace(/\/+$/, '');

/** Short path for messages: relative inside the current directory, absolute elsewhere. */
function shown(p) {
  const rel = path.relative(process.cwd(), p);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : p;
}

function fail(message) {
  console.error(`dev:init: ${message}`);
  process.exit(1);
}

if (!fs.existsSync(target)) {
  if (!fs.existsSync(template) || !fs.statSync(template).isDirectory()) {
    fail(`workspace-template/ not found at ${template}. It holds the starting content of a workspace; restore it and run again.`);
  }
  fs.cpSync(template, target, {
    recursive: true,
    filter: (source) => {
      const rel = path.relative(template, source);
      const top = rel.split(path.sep)[0];
      return top !== '.git' && top !== 'node_modules' && top !== '.board';
    },
  });
  console.log(`Created ${shown(target)} from workspace-template/`);
} else if (!fs.statSync(target).isDirectory()) {
  fail(`${target} exists and is not a directory`);
} else {
  console.log(`${shown(target)} already exists; leaving its files alone`);
}

// .board/config.json tells bin/board where the hub is ("hubUrl"); any other key, such as the
// "token" bin/board takes when BOARD_TOKEN is not set, is kept as it is.
const configFile = path.join(target, '.board', 'config.json');
let config = {};
try {
  config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  if (typeof config !== 'object' || config === null || Array.isArray(config)) config = {};
} catch {
  config = {};
}
config.hubUrl = hubUrl;
fs.mkdirSync(path.dirname(configFile), { recursive: true });
fs.writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`);
console.log(`Wrote .board/config.json (hubUrl ${hubUrl})`);

// The config must never be committed.
const gitignore = path.join(target, '.gitignore');
const ignored = fs.existsSync(gitignore) ? fs.readFileSync(gitignore, 'utf8') : '';
if (!/^\/?\.board\/?\s*$/m.test(ignored)) {
  fs.writeFileSync(gitignore, `${ignored}${ignored && !ignored.endsWith('\n') ? '\n' : ''}.board/\n`);
  console.log('Added .board/ to .gitignore');
}

function git(args, options = {}) {
  return spawnSync('git', args, { cwd: target, encoding: 'utf8', ...options });
}

if (fs.existsSync(path.join(target, '.git'))) {
  console.log('Git repository already initialised');
} else {
  const init = git(['init', '--quiet'], { stdio: 'inherit' });
  if (init.error || init.status !== 0) {
    fail(`git init failed in ${target}${init.error ? `: ${init.error.message}` : ''}. Is git installed?`);
  }
  console.log('Initialised a git repository');
}

// History starts with the template, so the first change an agent makes is a readable diff.
if (git(['rev-parse', '--verify', '--quiet', 'HEAD']).status === 0) {
  console.log('Repository already has commits');
} else {
  // Without a configured identity git refuses to commit. Use a neutral one for this commit only,
  // passed with -c so that no git config is changed.
  const identity = [];
  const configured = (key) => git(['config', '--get', key]).stdout.trim() !== '';
  if (!process.env.GIT_AUTHOR_NAME && !process.env.GIT_COMMITTER_NAME && !configured('user.name')) {
    identity.push('-c', 'user.name=Board setup');
  }
  if (!process.env.GIT_AUTHOR_EMAIL && !process.env.GIT_COMMITTER_EMAIL && !process.env.EMAIL && !configured('user.email')) {
    identity.push('-c', 'user.email=board-setup@localhost.invalid');
  }
  const add = git(['add', '--all']);
  const commit = add.status === 0 ? git([...identity, 'commit', '--quiet', '-m', 'Initial board']) : add;
  if (commit.error || commit.status !== 0) {
    fail(`could not create the initial commit in ${target}:\n${(commit.stderr || commit.stdout || String(commit.error)).trim()}`);
  }
  console.log(`Created the initial commit${identity.length ? ' (with a neutral author, as git has no identity configured)' : ''}`);
}

console.log('\nNext: pnpm dev, then open http://localhost:4400');
