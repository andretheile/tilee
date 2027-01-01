// In the tile's frame, once it is at rest: what of it a person cannot read or reach. A list with one entry for all that
// is wrong in the same way, each with the words of the tile that show where it is. What cannot be told for sure, such as
// the contrast of text on a picture, is left out. `byFinger`: the frame is on a phone.
(byFinger) => {
  const { innerWidth: W, innerHeight: H } = window;
  const isLine = H <= 100;
  const isOpen = document.documentElement.dataset.view === 'open';
  const faults = new Map();
  const measured = new Set();
  const words = (text) => text.replace(/\s+/g, ' ').trim().slice(0, 40);
  const nameOf = (element) => `${element.localName}${element.id ? `#${element.id}` : ''}${[...element.classList].map((name) => `.${name}`).join('')}`.slice(0, 60);
  const round = (size) => Math.round(size * 10) / 10;
  // `size`: how many pixels are cut or too wide, how high the letters are, or the contrast to one.
  function found(kind, element, size = 0, more = {}, alike = nameOf(element)) {
    const known = faults.get(`${kind} ${alike}`);
    if (known) known.count += 1;
    else faults.set(`${kind} ${alike}`, { kind, element: nameOf(element), words: '', count: 1, size: round(size), ...more });
  }

  const styles = new Map();
  const styleOf = (element) => styles.get(element) ?? styles.set(element, getComputedStyle(element)).get(element);
  function* upFrom(element) {
    for (let at = element; at; at = at.parentElement) yield at;
  }
  const isShown = (element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true });

  // Whatever CSS writes a colour as, a canvas has it as red, green, blue and how solid it is.
  const pen = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const colours = new Map();
  function colourOf(css) {
    if (!colours.has(css)) {
      pen.clearRect(0, 0, 1, 1);
      pen.fillStyle = css;
      pen.fillRect(0, 0, 1, 1);
      const [red, green, blue, solid] = pen.getImageData(0, 0, 1, 1).data;
      colours.set(css, [red, green, blue, solid / 255]);
    }
    return colours.get(css);
  }
  const over = ([red, green, blue, solid], ground) => [red, green, blue].map((part, at) => part * solid + ground[at] * (1 - solid));
  const light = (colour) => {
    const [red, green, blue] = colour.map((part) => (part / 255 <= 0.04045 ? part / 255 / 12.92 : ((part / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  const contrast = (one, other) => {
    const [low, high] = [light(one), light(other)].sort((a, b) => a - b);
    return (high + 0.05) / (low + 0.05);
  };

  const SHAPES = 'path, rect, circle, ellipse, polygon, line, polyline, image, use';
  // What an element lays under text at its own place: a colour, nothing, or null for what has no one colour.
  function layerOf(element) {
    if (/^(img|canvas|video|picture)$/.test(element.localName)) return null;
    const style = styleOf(element);
    if (element.matches(SHAPES)) {
      if (element.matches('image, use')) return null;
      if (style.fill === 'none') return [0, 0, 0, 0];
      if (!/^(rgb|color|#|ok|lab|lch|hsl)/.test(style.fill)) return null;
      const [red, green, blue, solid] = colourOf(style.fill);
      return [red, green, blue, solid * style.fillOpacity * style.opacity];
    }
    if (style.backgroundImage !== 'none') return null;
    for (const part of ['::before', '::after']) {
      const drawn = getComputedStyle(element, part);
      if (drawn.content !== 'none' && drawn.content !== 'normal' && (drawn.backgroundImage !== 'none' || colourOf(drawn.backgroundColor)[3] > 0)) return null;
    }
    return colourOf(style.backgroundColor);
  }
  const surface = getComputedStyle(document.documentElement).getPropertyValue('--board-surface') || '#fff';
  // The colour behind the text of an element at this place; null when it has more than one.
  function groundOf(element, x, y) {
    const here = document.elementsFromPoint(x, y);
    // What takes no press is not among them, so it may lie there unseen.
    if (!here.includes(element)) return null;
    const svg = element.closest('svg');
    if (svg) {
      const lies = ({ left, right, top, bottom }) => left <= x && right >= x && top <= y && bottom >= y;
      const unseen = [...svg.querySelectorAll(SHAPES)].some((shape) => !here.includes(shape) && styleOf(shape).pointerEvents === 'none' && styleOf(shape).fill !== 'none' && lies(shape.getBoundingClientRect()));
      if (unseen) return null;
    }
    const layers = [];
    for (const under of here.slice(here.indexOf(element))) {
      const layer = layerOf(under);
      if (!layer) return null;
      layers.push(layer);
      if (layer[3] === 1) break;
    }
    return layers.reverse().reduce((ground, layer) => over(layer, ground), colourOf(surface).slice(0, 3));
  }

  // What of an element can be seen: the frame, less what the boxes around it cut off.
  function windowOf(element) {
    const seen = { left: 0, top: isOpen ? -Infinity : 0, right: W, bottom: isOpen ? Infinity : H, isMeant: false, scrolls: false, isOfTile: false };
    for (const around of upFrom(element)) {
      const style = styleOf(around);
      if (around === document.body || style.position === 'fixed') break;
      if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
      const box = around.getBoundingClientRect();
      if (/auto|scroll/.test(style.overflowX + style.overflowY)) seen.scrolls = true;
      if (style.textOverflow === 'ellipsis' || style.webkitLineClamp !== 'none') seen.isMeant = true;
      if (box.bottom < seen.bottom || box.top > seen.top) seen.isOfTile = true;
      seen.left = Math.max(seen.left, box.left);
      seen.top = Math.max(seen.top, box.top);
      seen.right = Math.min(seen.right, box.right);
      seen.bottom = Math.min(seen.bottom, box.bottom);
    }
    return seen;
  }

  function texts() {
    const all = [];
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walk.nextNode() && all.length < 1500) {
      const node = walk.currentNode;
      const element = node.parentElement;
      if (!/[\p{L}\p{N}]/u.test(node.data) || element.closest('script, style, template, option, noscript, title') || !isShown(element)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const seen = windowOf(element);
      // One that is a point in size is there for whoever has the page read to them.
      if (seen.right - seen.left < 3 || seen.bottom - seen.top < 3) continue;
      const boxes = [...range.getClientRects()].filter((box) => box.width > 1 && box.height > 1);
      const visible = boxes.filter((box) => box.right > seen.left + 1 && box.left < seen.right - 1 && box.bottom > seen.top + 1 && box.top < seen.bottom - 1);
      if (visible.length) all.push({ node, element, seen, boxes: visible, words: words(node.data) });
    }
    return all;
  }

  // A word of a script that breaks its lines between words, as long as there is room for on any phone. No address and no
  // number is one, since those have to break somewhere.
  const LETTER = '[\\p{Script=Latin}\\p{Script=Greek}\\p{Script=Cyrillic}\\p{M}]';
  const WORD = new RegExp(`(?<=^|[\\s("„“‚‘«»-])${LETTER}{3,24}(?=[.,;:!?)"“”’»«…]*(?:$|[\\s-]))`, 'gu');
  // The first word that goes on in another line without a hyphen. Where the browser may set one, nothing tells whether it did.
  function brokenWord(node, seen) {
    const { overflowWrap, wordBreak, lineBreak, hyphens } = styleOf(node.parentElement);
    if (hyphens === 'auto' || (overflowWrap === 'normal' && !/^break-/.test(wordBreak) && lineBreak !== 'anywhere')) return undefined;
    const range = document.createRange();
    return [...node.data.matchAll(WORD)].slice(0, 400).find(({ 0: word, index }) => {
      range.setStart(node, index);
      range.setEnd(node, index + word.length);
      const [first, ...more] = range.getClientRects();
      const last = more.at(-1);
      return last && last.top + last.bottom > 2 * first.bottom && last.bottom <= seen.bottom + 1 && first.top >= seen.top - 1;
    })?.[0];
  }

  function measureText({ node, element, seen, boxes, words }) {
    for (const box of boxes) {
      const [side, foot] = [Math.max(box.right - seen.right, seen.left - box.left), Math.max(box.bottom - seen.bottom, seen.top - box.top)];
      if (side > 2 && !seen.isMeant && !seen.scrolls) return found('cut', element, side, { words });
      // At the foot of a phone's board the frame fades, and says that there is more.
      const isTold = byFinger && !isOpen && !seen.isOfTile;
      if (foot > box.height / 4 && !seen.scrolls && !isTold && !isLine) return found('half_line', element, foot, { words });
    }
    const broken = brokenWord(node, seen);
    if (broken) found('broken_word', element, 0, { words: broken });
    const style = styleOf(element);
    const svg = element.closest('svg');
    const drawn = svg && element.getScreenCTM?.();
    const size = parseFloat(style.fontSize) * (drawn ? Math.hypot(drawn.a, drawn.b) : 1);
    if (size < 9.5) found('small_text', element, size, { words });

    const box = boxes.find(({ top, bottom }) => top + bottom > 0 && top + bottom < 2 * H);
    if (!box || element.closest(':disabled, [aria-disabled="true"]')) return;
    const ground = groundOf(element, Math.min(Math.max((box.left + box.right) / 2, 0), W - 1), (box.top + box.bottom) / 2);
    const css = svg ? style.fill : style.webkitTextFillColor;
    if (!ground || !/^(rgb|color|ok|lab|lch|hsl)/.test(css)) return;
    const [red, green, blue, solid] = colourOf(css);
    const opacity = [...upFrom(element)].reduce((product, around) => product * styleOf(around).opacity, solid * (svg ? style.fillOpacity : 1));
    const ink = over([red, green, blue, opacity], ground);
    const ratio = contrast(ink, ground);
    const needs = size >= 24 || (size >= 18.66 && style.fontWeight >= 700) ? 3 : 4.5;
    // Rounded down, so that it is never said to be what it needs to be.
    if (ratio < needs) found('contrast', element, Math.floor(ratio * 10) / 10, { words, needs }, [ink, ground].join());
  }

  function measureOverlaps(all) {
    const boxes = all.flatMap(({ element, words, boxes }) => boxes.map((box) => ({ element, words, box }))).slice(0, 900);
    for (const [at, one] of boxes.entries()) {
      for (const other of boxes.slice(at + 1)) {
        if (one.element.contains(other.element) || other.element.contains(one.element)) continue;
        const [left, right] = [Math.max(one.box.left, other.box.left), Math.min(one.box.right, other.box.right)];
        const [top, bottom] = [Math.max(one.box.top, other.box.top), Math.min(one.box.bottom, other.box.bottom)];
        if (right - left <= 3 || bottom - top <= 0.35 * Math.min(one.box.height, other.box.height)) continue;
        const here = document.elementsFromPoint((left + right) / 2, (top + bottom) / 2);
        if (here.includes(one.element) && here.includes(other.element)) return found('overlap', other.element, bottom - top, { words: one.words, other: other.words });
      }
    }
  }

  const PRESSED = 'button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button], [role=checkbox], [role=switch], [role=tab]';
  // A finger meets it when most places close to its middle are its own, as an area around a small button is.
  function measurePresses() {
    for (const element of document.querySelectorAll(PRESSED)) {
      if (measured.has(element)) continue;
      const { left, top, width, height } = element.getBoundingClientRect();
      const [x, y] = [left + width / 2, top + height / 2];
      if (!isShown(element) || width < 2 || height < 2 || (width >= 40 && height >= 40) || x < 0 || y < 0 || x > W || y > H) continue;
      const label = element.closest('label') ?? element.labels?.[0];
      const isIts = (at) => at && (element.contains(at) || label?.contains(at));
      // Scrolled away in a list, or under something else.
      if (!isIts(document.elementFromPoint(x, y))) continue;
      measured.add(element);
      const around = [-20, -10, 0, 10, 20].flatMap((across) => [-20, -10, 0, 10, 20].map((down) => [x + across, y + down]));
      // What a list has scrolled away comes with a scroll, as what is outside the frame does.
      const list = [...upFrom(element)].find((around) => around !== element && /auto|scroll/.test(styleOf(around).overflowY))?.getBoundingClientRect();
      const its = around.filter(([x, y]) => x < 0 || y < 0 || x >= W || y >= H || y < list?.top || y >= list?.bottom || isIts(document.elementFromPoint(x, y)));
      const name = element.innerText || element.getAttribute('aria-label') || element.placeholder || element.type || '';
      if (its.length < 15) found('small_to_press', element, Math.min(width, height), { words: words(name) });
    }
  }

  const wider = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - W;
  if (wider > 1) found('sideways', document.body, wider);
  const isPainted = (element) => element.matches('svg, canvas, img, video, input, button') || styleOf(element).backgroundImage !== 'none' || colourOf(styleOf(element).backgroundColor)[3] > 0;
  const isDrawn = (element) => isShown(element) && element.getBoundingClientRect().width > 4 && element.getBoundingClientRect().height > 4 && isPainted(element);
  if (!texts().length && ![...document.body.querySelectorAll('*')].slice(0, 2000).some(isDrawn)) found('blank', document.body);
  // An opened tile is looked at down to its end, a frame at a time.
  const end = isOpen ? Math.min(document.documentElement.scrollHeight, 6 * H) : 1;
  for (let down = 0; down < end; down += H) {
    if (isOpen) scrollTo({ top: down, behavior: 'instant' });
    const all = texts().filter(({ boxes }) => boxes.some(({ top, bottom }) => top + bottom > 0 && top + bottom < 2 * H));
    for (const text of all) if (!measured.has(text.node)) measureText(text);
    all.forEach(({ node }) => measured.add(node));
    measureOverlaps(all);
    if (byFinger && !isLine) measurePresses();
  }
  if (isOpen) scrollTo({ top: 0, behavior: 'instant' });
  return [...faults.values()].slice(0, 12);
}
