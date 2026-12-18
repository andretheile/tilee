// What the hub and the runner say to a person, read from their source:
// every text in the files that make such sentences that looks like a sentence for a person and does
// not come from a table of codes (hub/src/said.ts, runner/src/said.ts). Used by said.test.ts; run it
// by hand to see what is left in some files:
//
//   node hub/test/said-scan.ts runner/src/chat.ts
//
// "Looks like a sentence for a person": it starts with a capital letter and has three words or more.
// The hub's and the runner's words for developers and agents (an API error's message, a refusal of a
// malformed trigger, a log line) start with a small letter, as they always have, or are arguments of
// a log call; what is rightly not a coded sentence (a prompt for an agent, a commit message, text a
// vendor or a script wrote) is marked with a comment `said-ignore` on its line or the line before.

import fs from 'node:fs';
import path from 'node:path';
import { parseSync } from 'vite';

export const ROOT = path.resolve(import.meta.dirname, '..', '..');

/**
 * The files that make what the page shows of the hub and the runner as it comes: chat notices and
 * why a run ended, what a run is doing, the agents' state and their sign-ins, connecting a service,
 * secrets, restores (of the board, and of one widget with its history), refreshes, edits
 * from the page, jobs, routines, the share log, the first visit.
 */
export const SAYING_FILES = [
  'hub/src/chat.ts', 'hub/src/routines.ts', 'hub/src/agent-access.ts', 'hub/src/sharing.ts', 'hub/src/shares.ts', 'hub/src/logins.ts',
  'hub/src/connects.ts', 'hub/src/onboarding.ts', 'hub/src/provisioning.ts', 'hub/src/jobs.ts', 'hub/src/triggers.ts', 'hub/src/checks.ts',
  'hub/src/agents.ts', 'hub/src/validate.ts', 'hub/src/workspace.ts', 'hub/src/boards.ts', 'hub/src/files.ts',
  'runner/src/chat.ts', 'runner/src/agent-run.ts', 'runner/src/agents/common.ts', 'runner/src/agents/claude.ts', 'runner/src/agents/codex.ts',
  'runner/src/agents/grok.ts', 'runner/src/agents/antigravity.ts', 'runner/src/agents/copilot.ts', 'runner/src/agents/opencode.ts', 'runner/src/agents-report.ts',
  'runner/src/access.ts', 'runner/src/login.ts', 'runner/src/login-crypto.ts', 'runner/src/connect.ts', 'runner/src/secrets.ts',
  'runner/src/restore.ts', 'runner/src/widget-history.ts', 'runner/src/scheduler.ts', 'runner/src/board-edit.ts', 'runner/src/jobs.ts', 'runner/src/usage.ts',
  'runner/src/internet.ts', 'runner/src/runner.ts',
  // Why a copy cannot be offered, and what a take says.
  'hub/src/library-check.ts', 'hub/src/library-api.ts', 'hub/src/library-take.ts', 'hub/src/library-update.ts', 'runner/src/take.ts', 'runner/src/offers.ts',
] as const;

export interface Found {
  file: string;
  line: number;
  text: string;
}

type Node = { type: string; start: number; end: number; [key: string]: unknown };

const isNode = (value: unknown): value is Node => typeof value === 'object' && value !== null && typeof (value as Node).type === 'string';

/** Calls whose arguments are for logs and developers. */
const QUIET_CALLS = /(^|\.)(log|info|warn|error|debug)$|^console\./;

/** Whether a text looks like a sentence for a person: a capital letter first, and three words or more. */
export function looksLikeSentence(raw: string): boolean {
  const text = raw.replace(/\s+/g, ' ').trim();
  return /^[A-Z][a-z’']/.test(text) && text.split(' ').length >= 3 && /[a-z]{2}/.test(text);
}

function calleeName(node: Node): string {
  const callee = node.callee as Node;
  if (callee.type === 'Identifier') return callee.name as string;
  if (callee.type === 'MemberExpression') {
    const property = callee.property as Node;
    const object = callee.object as Node;
    const left = object.type === 'Identifier' ? (object.name as string) : object.type === 'MemberExpression' ? calleeName({ ...node, callee: object } as Node) : '?';
    return `${left}.${property.type === 'Identifier' ? (property.name as string) : '?'}`;
  }
  return '';
}

function textOf(node: Node): string | null {
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'StringLiteral') return node.value as string;
  if (node.type === 'TemplateLiteral') return (node.quasis as Node[]).map((q) => (q.value as { cooked: string | null }).cooked ?? '').join('{…}');
  return null;
}

/** The texts of one file that look like sentences for a person and are not marked `said-ignore`. */
export function scanFile(rel: string): Found[] {
  const file = path.join(ROOT, rel);
  const source = fs.readFileSync(file, 'utf8');
  const result = parseSync(file, source);
  if (result.errors.length) throw new Error(`${rel}: ${result.errors[0]!.message}`);
  const lineStarts = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === '\n') lineStarts.push(i + 1);
  const lineOf = (offset: number): number => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (lineStarts[mid]! <= offset) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };
  const ignored = new Set<number>();
  for (const comment of result.comments) {
    if (!comment.value.includes('said-ignore')) continue;
    const line = lineOf(comment.start);
    ignored.add(line);
    ignored.add(line + 1);
  }
  const found: Found[] = [];
  const visit = (node: Node, quiet: boolean): void => {
    if (node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration') return;
    if (node.type === 'CallExpression' || node.type === 'NewExpression') {
      const name = node.type === 'CallExpression' ? calleeName(node) : '';
      if (QUIET_CALLS.test(name)) quiet = true;
    }
    const text = textOf(node);
    if (text !== null) {
      const line = lineOf(node.start);
      if (!quiet && !ignored.has(line) && looksLikeSentence(text)) found.push({ file: rel, line, text });
      if (node.type !== 'TemplateLiteral') return;
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === 'type' || key === 'start' || key === 'end' || key === 'typeAnnotation' || key === 'returnType' || key === 'typeArguments' || key === 'typeParameters') continue;
      if (Array.isArray(child)) {
        for (const item of child) if (isNode(item)) visit(item, quiet);
      } else if (isNode(child)) visit(child, quiet);
    }
  };
  visit(result.program as unknown as Node, false);
  return found;
}

export function scanAll(files: readonly string[] = SAYING_FILES): Found[] {
  return files.flatMap((f) => scanFile(f));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const files = process.argv.slice(2);
  for (const f of scanAll(files.length ? files : SAYING_FILES)) console.log(`${f.file}:${f.line}  ${JSON.stringify(f.text)}`);
}
