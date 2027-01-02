// A browser that translates the page changes it below React's hands. Chrome and Edge join the texts that stand beside each
// other, and put elements of their own (<font>) in the place of each; Firefox takes all out of a paragraph and puts its own
// order back. React still has the texts that it made. When it takes one away then, or puts something before it, the browser
// refuses, and React takes the whole page down; what it writes into one is seen by nobody.
//
// So this remembers what stood in an element before a translation, and puts it back as soon as React goes on with it. The
// browser hears of that and translates it anew.

/** What stood in an element before its texts were translated, in order. */
const stood = new WeakMap<Node, ChildNode[]>();
/** A text that a translation took out, and the element that it was in. */
const takenFrom = new WeakMap<Node, Node>();
/** What a translation wrote into a text of the page, and what was there. */
const written = new WeakMap<Node, { was: string; is: string }>();
/** What a translation put there itself. */
const foreign = new WeakSet<Node>();
/** What the page took away itself, which never comes back. */
const removed = new WeakSet<Node>();

const { removeChild, insertBefore } = Node.prototype;

const isFont = (node: Node) => node.nodeName === 'FONT';
const isText = (node: Node) => node.nodeType === Node.TEXT_NODE;

/** What was in the element before these changes of it, the oldest first. */
function before(parent: Node, changes: MutationRecord[]): ChildNode[] {
  let nodes = [...parent.childNodes];
  for (const { addedNodes, removedNodes, previousSibling, nextSibling } of changes.toReversed()) {
    const added = new Set<Node>(addedNodes);
    nodes = nodes.filter((node) => !added.has(node));
    const next = nextSibling ? nodes.indexOf(nextSibling as ChildNode) : -1;
    const at = next >= 0 ? next : previousSibling ? nodes.indexOf(previousSibling as ChildNode) + 1 : 0;
    nodes.splice(at, 0, ...([...removedNodes] as ChildNode[]));
  }
  return nodes;
}

/** Learns from what changed, whoever did it, what a translation took out of which element. */
function learn(records: MutationRecord[]): void {
  const lists = new Map<Node, MutationRecord[]>();
  const old = new Map<Node, string>();
  /** The elements in which the page wrote into a text that is not there now. */
  const late = new Set<Node>();
  for (const record of records) {
    const { target, type, oldValue } = record;
    const parent = takenFrom.get(target);
    if (type === 'childList') lists.set(target, lists.get(target)?.concat(record) ?? [record]);
    else if (parent) late.add(parent);
    else if (!old.has(target)) old.set(target, oldValue ?? '');
  }
  for (const [parent, changes] of lists) {
    const isGone = (node: Node) => removed.has(node) && node.parentNode !== parent;
    const [added, taken] = [changes.flatMap(({ addedNodes }) => [...addedNodes]), changes.flatMap(({ removedNodes }) => [...removedNodes])];
    const known = stood.get(parent) ?? [];
    const was = taken.some((node) => isText(node) && node.parentNode !== parent && !isGone(node)) ? before(parent, changes) : [];
    // Beside what it takes a translation leaves something: its own elements, or texts of the page that say more now.
    const isLeft = (node: Node) => node.parentNode === parent && (old.has(node) || added.includes(node));
    if (was.length === 0 || (!added.some(isFont) && !was.some(isLeft))) {
      // The page wrote something else into the element: what stood there is over.
      if (taken.some((node) => foreign.has(node)) && !added.some((node) => takenFrom.get(node) === parent)) forget(parent);
      continue;
    }
    const own = was.filter((node) => !foreign.has(node) && !isGone(node));
    known.forEach((node, i) => {
      if (!own.includes(node) && !isGone(node)) own.splice(i === 0 ? 0 : own.indexOf(known[i - 1]!) + 1, 0, node);
    });
    for (const node of added) if (!own.includes(node as ChildNode) && (isFont(node) || isText(node))) foreign.add(node);
    for (const node of own) {
      const text = old.get(node);
      const wrote = written.get(node);
      if (text !== undefined) written.set(node, { was: wrote?.is === text ? wrote.was : text, is: node.nodeValue! });
      if (node.parentNode === parent || !isText(node)) continue;
      takenFrom.set(node, parent);
      // What the page writes into it is heard though it is not in the document.
      observer.observe(node, { characterData: true, characterDataOldValue: true });
    }
    stood.set(parent, own);
  }
  late.forEach(putBack);
}

const observer = new MutationObserver(learn);

function forget(parent: Node): void {
  for (const node of stood.get(parent) ?? []) takenFrom.delete(node);
  stood.delete(parent);
}

/** Puts what stood in the element back in its place, with the texts of the page. */
function putBack(parent: Node): void {
  learn(observer.takeRecords());
  const nodes = stood.get(parent);
  if (!nodes) return;
  forget(parent);
  for (const node of [...parent.childNodes]) if (foreign.has(node)) removeChild.call(parent, node);
  let last: ChildNode | null = null;
  for (const node of nodes) {
    if (removed.has(node) && node.parentNode !== parent) continue;
    const text = written.get(node);
    written.delete(node);
    if (text && node.nodeValue === text.is) node.nodeValue = text.was;
    if (node.parentNode !== parent) insertBefore.call(parent, node, last ? last.nextSibling : parent.firstChild);
    last = node;
  }
  // Of that there is nothing to learn.
  observer.takeRecords();
}

/** Has the page go on when the browser translates it. It is called once, before React draws anything. */
export function bearTranslation(): void {
  Node.prototype.removeChild = function <T extends Node>(this: Node, child: T): T {
    if (child.parentNode !== this) putBack(this);
    removed.add(child);
    // A text that is nowhere needs nobody to take it away.
    if (!child.parentNode && isText(child)) return child;
    return removeChild.call(this, child) as T;
  };
  Node.prototype.insertBefore = function <T extends Node>(this: Node, node: T, next: Node | null): T {
    if (next && next.parentNode !== this) putBack(this);
    return insertBefore.call(this, node, next && !next.parentNode && isText(next) ? null : next) as T;
  };
  observer.observe(document, { subtree: true, childList: true, characterData: true, characterDataOldValue: true });
}
