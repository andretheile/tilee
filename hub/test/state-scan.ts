// What a module of the hub keeps at its top level that could hold state from one request to the
// next: such state belongs in the classes made for it (the event bus, the trigger hub, the limiters,
// the waits, the queues), and nowhere else. Used by state.test.ts; run it by hand to see what it finds:
//
//   node hub/test/state-scan.ts [hub/src/<file>.ts …]
//
// Found is, at a module's top level (also when exported):
// - every `let` and `var`: a binding that can change;
// - every `const` whose value is changed inside a function (a method that changes it, such as
//   `set`, `push` or `add`, an assignment to one of its properties, `++`, `delete`, or
//   `Object.assign`/`randomFillSync` with it): a table filled once while the module loads is no
//   state, one that a request fills is;
// - every `const` made with `new` of one of the hub's own classes: one instance for every hub in the
//   process;
// - every `static` field of a class that is not a plain constant.
// The allow-list in state.test.ts names each case that stays, with its reason.

import fs from 'node:fs';
import path from 'node:path';
import { parseSync } from 'vite';

export const ROOT = path.resolve(import.meta.dirname, '..', '..');
const SRC = path.join(ROOT, 'hub', 'src');

export interface StateFound {
  /** Relative to the repository: `hub/src/<file>.ts`. */
  file: string;
  name: string;
  line: number;
  why: string;
}

type Node = { type: string; start: number; end: number; [key: string]: unknown };
const isNode = (value: unknown): value is Node => typeof value === 'object' && value !== null && typeof (value as Node).type === 'string';

/** Methods that change the object they are called on. */
const CHANGING_METHODS = new Set(['set', 'add', 'delete', 'clear', 'push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin', 'record', 'reset']);
/** Functions that change their first argument. */
const CHANGING_FUNCTIONS = new Set(['Object.assign', 'randomFillSync', 'crypto.randomFillSync', 'crypto.getRandomValues', 'Object.defineProperty']);

/** Every hub source file the scan reads: hub/src, without the widget SDK (browser code) and type declarations. */
export function hubSources(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'sdk') walk(full);
      } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) out.push(path.relative(ROOT, full));
    }
  };
  walk(SRC);
  return out.sort();
}

/** The names of the classes the hub declares (exported or not), for `new` of one of them at a module's top level. */
export function hubClasses(files: readonly string[] = hubSources()): Set<string> {
  const names = new Set<string>();
  for (const rel of files) {
    for (const match of fs.readFileSync(path.join(ROOT, rel), 'utf8').matchAll(/^(?:export )?(?:abstract )?class ([A-Za-z_$][\w$]*)/gm)) names.add(match[1]!);
  }
  return names;
}

function unwrap(node: Node | null | undefined): Node | null {
  let n = node ?? null;
  while (n && ['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'ParenthesizedExpression', 'TSTypeAssertion'].includes(n.type)) n = n.expression as Node;
  return n;
}

/** The identifier at the root of `a.b[c].d`, or null. */
function rootName(node: Node | null): string | null {
  let n = unwrap(node);
  while (n && (n.type === 'MemberExpression' || n.type === 'ChainExpression')) n = unwrap((n.type === 'ChainExpression' ? n.expression : n.object) as Node);
  return n?.type === 'Identifier' ? (n.name as string) : null;
}

function calleeName(node: Node): string {
  const callee = unwrap(node.callee as Node);
  if (!callee) return '';
  if (callee.type === 'Identifier') return callee.name as string;
  if (callee.type === 'MemberExpression') {
    const object = unwrap(callee.object as Node);
    const property = callee.property as Node;
    return `${object?.type === 'Identifier' ? (object.name as string) : '?'}.${property.type === 'Identifier' ? (property.name as string) : '?'}`;
  }
  return '';
}

/** Scans one source text. `rel` names it in what is found; `classes` are the hub's own. */
export function scanSource(rel: string, source: string, classes: ReadonlySet<string> = new Set()): StateFound[] {
  const result = parseSync(rel.endsWith('.ts') ? rel : `${rel}.ts`, source);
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
  const found: StateFound[] = [];
  const consts = new Map<string, Node>();
  const program = result.program as unknown as Node;

  for (const raw of program.body as Node[]) {
    const statement = raw.type === 'ExportNamedDeclaration' || raw.type === 'ExportDefaultDeclaration' ? ((raw.declaration as Node | null) ?? raw) : raw;
    if (statement.type === 'VariableDeclaration') {
      for (const declarator of statement.declarations as Node[]) {
        const id = declarator.id as Node;
        const names = id.type === 'Identifier' ? [id.name as string] : [];
        for (const name of names) {
          if (statement.kind !== 'const') {
            found.push({ file: rel, name, line: lineOf(declarator.start), why: `a top-level ${statement.kind as string}` });
            continue;
          }
          consts.set(name, declarator);
          const init = unwrap(declarator.init as Node | null);
          if (init?.type === 'NewExpression') {
            const callee = unwrap(init.callee as Node);
            const made = callee?.type === 'Identifier' ? (callee.name as string) : '';
            if (classes.has(made)) found.push({ file: rel, name, line: lineOf(declarator.start), why: `an instance of the hub's class ${made}` });
          }
        }
      }
    } else if (statement.type === 'ClassDeclaration') {
      const body = (statement.body as Node).body as Node[];
      for (const member of body) {
        if (member.type !== 'PropertyDefinition' || member.static !== true) continue;
        const key = member.key as Node;
        const name = `${(statement.id as Node | null)?.name ?? '?'}.${key.type === 'Identifier' || key.type === 'PrivateIdentifier' ? (key.name as string) : '?'}`;
        const value = unwrap(member.value as Node | null);
        const constant = member.readonly === true && (!value || value.type === 'Literal' || value.type === 'TemplateLiteral');
        if (!constant) found.push({ file: rel, name, line: lineOf(member.start), why: 'a static field of a class' });
      }
    }
  }

  // Where a top-level const is changed inside a function.
  const changed = new Map<string, number>();
  const note = (name: string | null, at: number, shadowed: ReadonlySet<string>) => {
    if (name && consts.has(name) && !shadowed.has(name) && !changed.has(name)) changed.set(name, at);
  };
  const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression', 'MethodDefinition', 'PropertyDefinition', 'StaticBlock']);
  /** The names a function declares itself (its parameters and its own consts and lets), which hide a top-level one of the same name. */
  const declared = (node: Node): Set<string> => {
    const names = new Set<string>();
    const add = (pattern: Node | null | undefined) => {
      if (!pattern) return;
      if (pattern.type === 'Identifier') names.add(pattern.name as string);
      else if (pattern.type === 'AssignmentPattern') add(pattern.left as Node);
      else if (pattern.type === 'RestElement') add(pattern.argument as Node);
      else if (pattern.type === 'ArrayPattern') for (const element of pattern.elements as (Node | null)[]) add(element);
      else if (pattern.type === 'ObjectPattern') for (const property of pattern.properties as Node[]) add((property.value as Node) ?? (property.argument as Node));
      else if (pattern.type === 'TSParameterProperty') add(pattern.parameter as Node);
    };
    for (const param of (node.params as Node[] | undefined) ?? []) add(param);
    const visit = (n: Node, top: boolean) => {
      if (!top && FUNCTIONS.has(n.type)) return;
      if (n.type === 'VariableDeclaration') for (const d of n.declarations as Node[]) add(d.id as Node);
      for (const [key, child] of Object.entries(n)) {
        if (key === 'type' || key === 'start' || key === 'end') continue;
        if (Array.isArray(child)) for (const item of child) if (isNode(item)) visit(item, false);
        else if (isNode(child)) visit(child, false);
      }
    };
    const body = node.body as Node | undefined;
    if (body && isNode(body)) visit(body, true);
    return names;
  };
  const walk = (node: Node, inFunction: boolean, shadowed: ReadonlySet<string>) => {
    let hidden = shadowed;
    if (FUNCTIONS.has(node.type)) {
      inFunction = true;
      const own = declared(node);
      if (own.size) hidden = new Set([...shadowed, ...own]);
    }
    if (inFunction) {
      if (node.type === 'AssignmentExpression') {
        const left = unwrap(node.left as Node);
        if (left && left.type === 'MemberExpression') note(rootName(left), node.start, hidden);
      } else if (node.type === 'UpdateExpression') {
        const argument = unwrap(node.argument as Node);
        if (argument && argument.type === 'MemberExpression') note(rootName(argument), node.start, hidden);
      } else if (node.type === 'UnaryExpression' && node.operator === 'delete') {
        note(rootName(node.argument as Node), node.start, hidden);
      } else if (node.type === 'CallExpression') {
        const callee = unwrap(node.callee as Node);
        if (callee?.type === 'MemberExpression') {
          const property = callee.property as Node;
          if (property.type === 'Identifier' && CHANGING_METHODS.has(property.name as string)) note(rootName(callee.object as Node), node.start, hidden);
        }
        if (CHANGING_FUNCTIONS.has(calleeName(node))) note(rootName(((node.arguments as Node[])[0] ?? null) as Node | null), node.start, hidden);
      }
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === 'type' || key === 'start' || key === 'end' || key === 'typeAnnotation' || key === 'returnType' || key === 'typeParameters' || key === 'typeArguments') continue;
      if (Array.isArray(child)) {
        for (const item of child) if (isNode(item)) walk(item, inFunction, hidden);
      } else if (isNode(child)) walk(child, inFunction, hidden);
    }
  };
  walk(program, false, new Set());
  for (const [name, at] of changed) found.push({ file: rel, name, line: lineOf(at), why: 'a top-level const changed inside a function' });
  return found.sort((a, b) => a.line - b.line);
}

export function scanFiles(files: readonly string[] = hubSources()): StateFound[] {
  const classes = hubClasses();
  return files.flatMap((rel) => scanSource(rel, fs.readFileSync(path.join(ROOT, rel), 'utf8'), classes));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const files = process.argv.slice(2);
  for (const f of scanFiles(files.length ? files : hubSources())) console.log(`${f.file}:${f.line}  ${f.name}  (${f.why})`);
}
