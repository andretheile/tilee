// A browser that translates the page, as far as the page feels it: each text is taken out and stands again in elements
// or in an order of the browser's own. The words stay as they are, so that a test finds them.

/**
 * To be run in the page before its own code. `chrome` (and Edge) joins the texts beside each other and puts `<font>`
 * elements in their place, the numbers in some of their own. `firefox` takes all out of an element, writes the joined
 * text into the first of the texts, and leaves the others out.
 */
export function translates(as: 'chrome' | 'firefox'): void {
  const { removeChild, appendChild, insertBefore } = Node.prototype;
  const skipped = 'font, script, style, textarea, select, svg, title, [translate="no"]';
  const byFont = (parent: Element) => {
    parent.normalize();
    for (const text of [...parent.childNodes]) {
      if (!(text instanceof Text) || !text.data.trim()) continue;
      const outer = document.createElement('font');
      for (const part of text.data.split(/(\d+)/).filter(Boolean)) {
        const inner = document.createElement('font');
        inner.textContent = part;
        appendChild.call(outer, inner);
      }
      insertBefore.call(parent, outer, text);
      removeChild.call(parent, text);
    }
  };
  const byOrder = (parent: Element) => {
    const nodes = [...parent.childNodes];
    if (nodes.length < 2) return;
    for (const node of nodes) removeChild.call(parent, node);
    let last: Node | null = null;
    for (const node of nodes) {
      if (last instanceof Text && node instanceof Text) last.data += node.data;
      else appendChild.call(parent, (last = node));
    }
  };
  /** Its own changes are not translated again. */
  let own = false;
  const work = (found: Iterable<Element>) => {
    own = true;
    for (const parent of new Set(found)) {
      if (parent.isConnected && !parent.closest(skipped) && [...parent.childNodes].some((node) => node instanceof Text && node.data.trim())) (as === 'chrome' ? byFont : byOrder)(parent);
    }
    hears.takeRecords();
    own = false;
  };
  const hears = new MutationObserver((records) => {
    if (own) return;
    const found = records.flatMap(({ target, addedNodes }) => {
      const at = target instanceof Element ? target : target.parentElement;
      return [...(at ? [at] : []), ...[...addedNodes].flatMap((node) => (node instanceof Element ? [node, ...node.querySelectorAll('*')] : []))];
    });
    // It takes a moment, as a translation does.
    if (found.length > 0) setTimeout(() => work(found), 30);
  });
  hears.observe(document, { subtree: true, childList: true, characterData: true });
}
