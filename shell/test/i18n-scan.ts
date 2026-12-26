// The words of the page, read from its source: every sentence that
// goes through `t` or `tx`, and every text that looks like words and does not. Used by
// i18n.test.ts; run it by hand to see what is left in some files:
//
//   node shell/test/i18n-scan.ts Chat.tsx SettingsWindow.tsx
//
// A text that is rightly not translated (a product's name, an example of code, a value for a
// machine) is marked with a comment `i18n-ignore` on its line or the line before it, in JSX as
// `{/* i18n-ignore */}`.

import fs from 'node:fs';
import path from 'node:path';
import { parseSync } from 'vite';

export const SHELL_SRC = path.resolve(import.meta.dirname, '..', 'src');

/** Attributes whose text a person reads or hears. */
const TEXT_ATTRIBUTES = new Set(['title', 'aria-label', 'aria-description', 'aria-roledescription', 'aria-valuetext', 'placeholder', 'alt', 'label']);

/** Attributes for the browser, never shown: their values are not words. */
const MACHINE_ATTRIBUTES = new Set([
  'className', 'class', 'rel', 'sandbox', 'allow', 'referrerPolicy', 'type', 'name', 'role', 'id', 'htmlFor', 'href', 'src', 'srcDoc',
  'target', 'autoComplete', 'inputMode', 'enterKeyHint', 'pattern', 'accept', 'key', 'value', 'defaultValue', 'method', 'action',
  'lang', 'dir', 'style', 'd', 'viewBox', 'points', 'transform', 'fill', 'stroke', 'strokeLinecap', 'strokeLinejoin', 'fillRule',
  'clipRule', 'xmlns', 'loading', 'decoding', 'crossOrigin', 'draggable', 'spellCheck', 'autoCapitalize', 'autoCorrect', 'wrap',
  'aria-haspopup', 'aria-live', 'aria-controls', 'aria-labelledby', 'aria-describedby', 'aria-current', 'aria-orientation',
  'aria-sort', 'aria-autocomplete', 'aria-relevant', 'mode', 'kind', 'tone', 'size', 'variant', 'icon', 'as', 'testId',
]);

/** Names of agents and products: the same in every language. */
export const NAMES = new Set(['Claude Code', 'Codex', 'Gemini CLI', 'Grok Build', 'SpaceXSI', 'SuperGrok', 'X Premium Plus', 'GitHub Copilot CLI', 'Copilot CLI', 'Antigravity', 'Claude', 'Gemini', 'Cursor', 'GitHub', 'Google', 'Garmin', 'OpenAI', 'Anthropic', 'English', 'Deutsch']);

const CONTEXT = /#[a-z][a-z -]*$/;
const PLACE = /\{([a-zA-Z][a-zA-Z0-9]*)\}/g;

export interface Found {
  file: string;
  line: number;
  text: string;
}

export interface Scan {
  /** Keys given to `t` or `tx` as plain strings. */
  keys: Found[];
  /** Calls of `t` or `tx` whose key is not a plain string or a choice of plain strings. */
  dynamic: Found[];
  /** Texts that look like words and do not go through the catalog. */
  untranslated: Found[];
  /** Every plain string of the source, for finding keys nothing uses. */
  strings: Set<string>;
}

export function englishOf(key: string): string {
  return key.replace(CONTEXT, '');
}

/** The names of a sentence's places, each once. */
export function placesOf(text: string): string[] {
  return [...new Set([...text.matchAll(PLACE)].map((m) => m[1]!))].sort();
}

/** Whether a text looks like words a person reads. */
export function looksLikeWords(raw: string): boolean {
  const text = raw.replace(/\s+/g, ' ').trim();
  if (!/[A-Za-z]{2}/.test(text)) return false;
  if (NAMES.has(text)) return false;
  // "Settings", "Sign in", "Can't reach the hub", "Account: ".
  if (/^[A-Z][a-z’']+(?:$|[\s.,:;!?…’'"”)])/.test(text)) return true;
  // "just now", "in a moment", " · page account".
  const words = text.replace(/^[^A-Za-z]+/, '').replace(/[.!?…:]+$/, '');
  if (/^[a-z]+(?:[’'][a-z]+)?(?: [a-z]+(?:[’'][a-z]+)?)+$/.test(words)) return true;
  // "the password must have at least 10 characters."
  if (/\s/.test(text) && /[a-z][.!?…]$/.test(text)) return true;
  return false;
}

type Node = { type: string; start: number; end: number; [key: string]: unknown };

function isNode(value: unknown): value is Node {
  return typeof value === 'object' && value !== null && typeof (value as Node).type === 'string';
}

/** TS nodes that hold an expression to look into; every other TS node is a type. */
const TS_EXPRESSIONS = new Set(['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'TSTypeAssertion', 'TSInstantiationExpression']);

function attributeName(node: Node): string {
  const name = node.name as Node;
  if (name.type === 'JSXIdentifier') return name.name as string;
  if (name.type === 'JSXNamespacedName') return `${(name.namespace as Node).name}:${(name.name as Node).name}`;
  return '';
}

function calleeName(node: Node): string {
  const callee = node.callee as Node;
  if (callee.type === 'Identifier') return callee.name as string;
  if (callee.type === 'MemberExpression') {
    const object = callee.object as Node;
    const property = callee.property as Node;
    return `${object.type === 'Identifier' ? (object.name as string) : '?'}.${property.type === 'Identifier' ? (property.name as string) : '?'}`;
  }
  return '';
}

/** Calls whose arguments are for machines: selectors, events, logs. */
const MACHINE_CALLS = /(^console\.|\.(querySelector|querySelectorAll|closest|matches|addEventListener|removeEventListener|getElementById|setAttribute|removeAttribute|getAttribute|hasAttribute|getItem|setItem|removeItem|postMessage|setRequestHeader|getResponseHeader|startsWith|endsWith|includes|split|replace|test|exec)$|^(fetch|hubGet|hubFetch|send|RegExp|URL|URLSearchParams)$)/;

function templateText(node: Node): string {
  return (node.quasis as Node[]).map((q) => ((q.value as { cooked: string | null; raw: string }).cooked ?? '')).join('');
}

export function scanFile(file: string, source: string, scan: Scan): void {
  const result = parseSync(file, source);
  if (result.errors.length) throw new Error(`${file}: ${result.errors[0]!.message}`);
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
    if (comment.value.trim().startsWith('i18n-ignore')) {
      const line = lineOf(comment.start);
      ignored.add(line);
      ignored.add(line + 1);
    }
  }
  const relative = path.relative(SHELL_SRC, file);
  const report = (list: Found[], node: Node, text: string) => {
    const line = lineOf(node.start);
    if (list === scan.untranslated && ignored.has(line)) return;
    list.push({ file: relative, line, text });
  };
  const keyFrom = (node: Node | undefined): void => {
    if (!node) return;
    if (node.type === 'Literal' && typeof node.value === 'string') {
      scan.strings.add(node.value);
      report(scan.keys, node, node.value);
    }
    else if (node.type === 'ConditionalExpression') {
      keyFrom(node.consequent as Node);
      keyFrom(node.alternate as Node);
    } else if (node.type === 'TemplateLiteral') report(scan.dynamic, node, `a template literal as a key: \`${templateText(node)}\``);
    else if (TS_EXPRESSIONS.has(node.type)) keyFrom(node.expression as Node);
    else report(scan.dynamic, node, source.slice(node.start, Math.min(node.end, node.start + 80)));
  };

  const visit = (node: Node | null | undefined, parent: Node | null, skipWords: boolean): void => {
    if (!isNode(node)) return;
    switch (node.type) {
      case 'ImportDeclaration':
      case 'ExportAllDeclaration':
        return;
      case 'ExportNamedDeclaration':
        if (node.source) return;
        break;
      case 'Literal':
        if (typeof node.value === 'string') {
          scan.strings.add(node.value);
          if (!skipWords && looksLikeWords(node.value)) report(scan.untranslated, node, node.value);
        }
        return;
      case 'TemplateLiteral': {
        const text = templateText(node);
        if (!skipWords && looksLikeWords(text)) report(scan.untranslated, node, text);
        for (const expression of node.expressions as Node[]) visit(expression, node, skipWords);
        return;
      }
      case 'JSXText':
        if (/[A-Za-z]/.test(node.value as string) && !NAMES.has((node.value as string).trim())) report(scan.untranslated, node, (node.value as string).trim());
        return;
      case 'JSXAttribute': {
        const name = attributeName(node);
        const value = node.value as Node | null;
        if (!value) return;
        if (MACHINE_ATTRIBUTES.has(name) || name.startsWith('data-') || name.startsWith('on')) {
          if (value.type === 'JSXExpressionContainer') visit(value.expression as Node, node, true);
          return;
        }
        if (value.type === 'Literal' && typeof value.value === 'string') {
          scan.strings.add(value.value);
          const words = TEXT_ATTRIBUTES.has(name) ? /[A-Za-z]{2}/.test(value.value) && !NAMES.has(value.value) : looksLikeWords(value.value);
          if (words) report(scan.untranslated, value, value.value);
          return;
        }
        visit(value, node, skipWords);
        return;
      }
      case 'CallExpression':
      case 'NewExpression': {
        const name = node.type === 'CallExpression' ? calleeName(node) : calleeName(node);
        const args = node.arguments as Node[];
        if (name === 't' || name === 'tx') {
          keyFrom(args[0]);
          for (const arg of args.slice(1)) visit(arg, node, skipWords);
          visit(node.callee as Node, node, true);
          return;
        }
        if (MACHINE_CALLS.test(name)) {
          visit(node.callee as Node, node, true);
          for (const arg of args) visit(arg, node, true);
          return;
        }
        break;
      }
      case 'BinaryExpression':
        if (['===', '!==', '==', '!='].includes(node.operator as string)) {
          visit(node.left as Node, node, true);
          visit(node.right as Node, node, true);
          return;
        }
        break;
      case 'SwitchCase':
        if (node.test) visit(node.test as Node, node, true);
        for (const statement of node.consequent as Node[]) visit(statement, node, skipWords);
        return;
      case 'Property':
      case 'PropertyDefinition':
      case 'MethodDefinition':
        if (!node.computed) {
          visit(node.value as Node, node, skipWords);
          return;
        }
        break;
      case 'MemberExpression':
        visit(node.object as Node, node, skipWords);
        if (node.computed) visit(node.property as Node, node, true);
        return;
      default:
        if (node.type.startsWith('TS') && !TS_EXPRESSIONS.has(node.type)) return;
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === 'type' || key === 'start' || key === 'end' || key === 'typeAnnotation' || key === 'returnType' || key === 'typeArguments' || key === 'typeParameters') continue;
      if (Array.isArray(child)) {
        for (const item of child) if (isNode(item)) visit(item, node, skipWords);
      } else if (isNode(child)) visit(child, node, skipWords);
    }
  };
  visit(result.program as unknown as Node, null, false);
}

/** The page's source files: everything in shell/src but the catalog itself, and what the page has in common with the server (shared/ and rules/), whose English i18n/said.ts and i18n/errors.ts turn into the page's sentences. */
export function shellFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!['i18n', 'shared', 'rules'].includes(path.relative(SHELL_SRC, full))) walk(full);
      } else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(full);
    }
  };
  walk(SHELL_SRC);
  // The tables of error sentences and of the hub's and the runner's sentences are read as source too: their keys count.
  for (const name of ['errors.ts', 'said.ts', 'said-table.ts']) {
    const full = path.join(SHELL_SRC, 'i18n', name);
    if (fs.existsSync(full)) out.push(full);
  }
  return out.sort();
}

export function scanShell(only?: (file: string) => boolean): Scan {
  const scan: Scan = { keys: [], dynamic: [], untranslated: [], strings: new Set() };
  for (const file of shellFiles()) {
    if (only && !only(file)) continue;
    scanFile(file, fs.readFileSync(file, 'utf8'), scan);
  }
  return scan;
}

// By hand: the texts left in the files named, or in all of them.
if (import.meta.url === `file://${process.argv[1]}`) {
  const names = process.argv.slice(2);
  const scan = scanShell(names.length ? (file) => names.some((n) => file.endsWith(n)) : undefined);
  const { de } = (await import('../src/i18n/de.ts')) as { de: Record<string, string> };
  for (const f of scan.untranslated) console.log(`${f.file}:${f.line}  not in the catalog: ${JSON.stringify(f.text)}`);
  for (const f of scan.keys) if (!(f.text in de)) console.log(`${f.file}:${f.line}  no German: ${JSON.stringify(f.text)}`);
  for (const f of scan.dynamic) console.log(`${f.file}:${f.line}  key not a plain string: ${f.text}`);
  console.log(`${scan.untranslated.length} untranslated, ${scan.keys.filter((f) => !(f.text in de)).length} without German`);
}
