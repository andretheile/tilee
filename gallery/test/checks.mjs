// Checks that every starter must pass, written once: the rules for a widget's page read
// from the file, and what can only be seen in a browser (text cut off, a page that scrolls
// sideways, controls the keyboard cannot reach, the shape of the page).

// ---------------------------------------------------------------- the file

const ALLOWED_SCRIPT_HOSTS = ['https://cdn.jsdelivr.net/', 'https://cdnjs.cloudflare.com/'];

/** What the rules for a widget's page and the builder's manual forbid, found in the page's text. */
export function fileProblems(html) {
  const problems = [];
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  const styles = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]);
  const code = scripts.map((m) => m[2]).join('\n').replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '');
  const forbid = (pattern, what, text = code) => {
    if (pattern.test(text)) problems.push(what);
  };
  forbid(/\bfetch\s*\(/, 'uses fetch');
  forbid(/\bXMLHttpRequest\b/, 'uses XMLHttpRequest');
  forbid(/\bWebSocket\b|\bEventSource\b|\bsendBeacon\b/, 'opens a connection');
  forbid(/\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b|\bdocument\.cookie\b|\bcaches\./, 'uses browser storage');
  forbid(/\bimport\s*\(/, 'imports code at run time');
  forbid(/\bwindow\.open\s*\(|\blocation\s*(\.\s*(href|assign|replace)\b|=)/, 'opens or navigates a window');
  forbid(/\b(alert|confirm|prompt)\s*\(/, 'relies on alert, confirm or prompt, which do nothing on the board');
  forbid(/\bnew\s+Worker\b|\bserviceWorker\b/, 'starts a worker');
  for (const m of scripts) {
    const src = /\bsrc\s*=\s*["']?([^"'\s>]+)/i.exec(m[1]);
    if (src && !ALLOWED_SCRIPT_HOSTS.some((host) => src[1].startsWith(host))) problems.push(`loads a script from ${src[1]}`);
    if (src && !/@\d+\.\d+\.\d+/.test(src[1])) problems.push(`loads ${src[1]} without an exact version`);
  }
  const markup = html.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<style\b[\s\S]*?<\/style>/gi, '');
  forbid(/<link\b/i, 'has a <link> (stylesheets and fonts must be inline)', markup);
  forbid(/<(iframe|object|embed|frame)\b/i, 'embeds another document', markup);
  forbid(/<(img|source|video|audio|image|use)\b[^>]*\b(src|href|xlink:href)\s*=\s*["']?(?!data:|#)/i, 'loads a picture or media that is not inline', markup);
  forbid(/<a\b[^>]*target\s*=\s*["']?_self/i, 'navigates its own frame', markup);
  forbid(/<base\b/i, 'has a <base>', markup);
  const css = styles.join('\n') + [...markup.matchAll(/\bstyle\s*=\s*"([^"]*)"/gi)].map((m) => m[1]).join(';');
  forbid(/@import\b/, 'imports a stylesheet', css);
  forbid(/url\(\s*["']?(?!data:|#)/i, 'loads from a url() that is not inline', css);
  forbid(/@font-face/, 'declares a font', css);
  // Colours come only from the board's variables (the builder's manual, "Design rules"). Only the
  // values of declarations count: inside the innermost {…} and in style attributes, so that a
  // selector such as body:not(.x) #add is never read as a colour.
  const declarations = [...styles.join('\n').matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]);
  declarations.push(...[...markup.matchAll(/\bstyle\s*=\s*"([^"]*)"/gi)].map((m) => m[1]));
  const values = declarations.flatMap((block) => [...block.matchAll(/:\s*([^;]+)/g)].map((m) => m[1])).join('\n');
  forbid(/#[0-9a-fA-F]{3,8}\b/, 'has a colour of its own (hex) in its style', values);
  forbid(/\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/, 'has a colour of its own (a colour function) in its style', values);
  forbid(/(?<![-\w])(white|black|red|green|blue|gray|grey|orange|yellow|purple|pink|brown|silver|navy|teal)(?![-\w])/, 'names a colour of its own in its style', values);
  forbid(/["'`]#[0-9a-fA-F]{3,8}["'`]|\b(fill|stroke|color)\s*=\s*["']#[0-9a-fA-F]{3,8}/, 'has a colour of its own in its code or SVG', code + markup);
  return problems;
}

/** Text in the page itself that is not a placeholder: words a language would need. */
export function unlocalizedText(html) {
  const found = [];
  const markup = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const text = markup.replace(/<[^>]*>/g, ' ').replace(/\{\{t\.[a-zA-Z0-9]+\}\}/g, ' ').replace(/&[a-z]+;|&#\d+;/g, ' ');
  for (const word of text.match(/\p{L}{2,}/gu) ?? []) found.push(word);
  for (const m of markup.matchAll(/\b(aria-label|title|placeholder|alt|aria-description)\s*=\s*"([^"]*)"/gi)) {
    const rest = m[2].replace(/\{\{t\.[a-zA-Z0-9]+\}\}/g, '');
    if (/\p{L}{2,}/u.test(rest)) found.push(`${m[1]}="${m[2]}"`);
  }
  return found;
}

// ---------------------------------------------------------------- in the browser

/**
 * Run in the widget's frame. Text that is cut off: a piece of text outside the box of an ancestor
 * that clips it, or outside the frame, unless it is in a box that scrolls vertically (reachable)
 * or in a box that ends it with an ellipsis or a line clamp (shortened on purpose, and shown so).
 * Also: the page or the body scrolling sideways.
 */
export function layoutProblemsInPage() {
  const problems = [];
  const W = document.documentElement.clientWidth;
  const H = document.documentElement.clientHeight;
  const root = document.scrollingElement || document.documentElement;
  if (root.scrollWidth > W + 1) problems.push(`the page scrolls sideways (${root.scrollWidth} > ${W})`);
  if (document.body.scrollWidth > document.body.clientWidth + 1 && getComputedStyle(document.body).overflowX !== 'hidden') {
    problems.push(`the body scrolls sideways (${document.body.scrollWidth} > ${document.body.clientWidth})`);
  }
  const visible = (el) => {
    for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
      if (Number(cs.opacity) === 0 && e !== el) return false;
    }
    return true;
  };
  // A box that is visually hidden for screen readers on purpose.
  const srOnly = (el) => {
    const r = el.getBoundingClientRect();
    return r.width <= 1.5 || r.height <= 1.5;
  };
  // An ellipsis is drawn only by a block container (not by a flex or grid box); a line clamp by its box.
  const shortened = (cs) => (cs.textOverflow === 'ellipsis' && !/flex|grid/.test(cs.display)) || (cs.webkitLineClamp && cs.webkitLineClamp !== 'none');
  const describe = (node, text) => {
    const el = node.parentElement;
    const id = el.id ? `#${el.id}` : el.className && typeof el.className === 'string' ? `.${el.className.trim().split(/\s+/).join('.')}` : '';
    return `"${text.slice(0, 40)}" (${el.tagName.toLowerCase()}${id})`;
  };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const el = node.parentElement;
    if (!el || el.closest('script, style, template, noscript, title') || !visible(el) || srOnly(el)) continue;
    let rect;
    if (el instanceof SVGElement) rect = el.getBoundingClientRect();
    else {
      const range = document.createRange();
      range.selectNodeContents(node);
      rect = range.getBoundingClientRect();
    }
    if (rect.width === 0 && rect.height === 0) continue;
    let box = { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    let scrollsY = false;
    let cut = null;
    let aside = false;
    for (let a = el; a && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (a !== el || !(el instanceof SVGElement)) {
        const ar = a.getBoundingClientRect();
        const clipX = cs.overflowX !== 'visible';
        const clipY = cs.overflowY !== 'visible';
        if (shortened(cs) && clipX) {
          // Shortened on purpose: the box shows "…". From here on the box itself is what must fit.
          box = { left: ar.left, right: ar.right, top: Math.max(box.top, ar.top), bottom: Math.min(box.bottom, ar.bottom) };
          continue;
        }
        // A row of the blank form (t-blank) that has no room stands beside it whole, where nobody sees it.
        if (a.classList.contains('t-blank') && box.left >= ar.right) {
          aside = true;
          break;
        }
        if (clipX && (box.left < ar.left - 1 || box.right > ar.right + 1)) {
          cut = `cut off at the side by ${a.tagName.toLowerCase()}${a.id ? '#' + a.id : ''}`;
          break;
        }
        // Text in a box that scrolls vertically can be scrolled to: from here on only its sides count.
        if (cs.overflowY === 'auto' || cs.overflowY === 'scroll') scrollsY = true;
        if (clipY && !scrollsY && (box.top < ar.top - 1 || box.bottom > ar.bottom + 1)) {
          cut = `cut off at the top or bottom by ${a.tagName.toLowerCase()}${a.id ? '#' + a.id : ''}`;
          break;
        }
      }
    }
    if (aside) continue;
    if (!cut && (box.left < -1 || box.right > W + 1)) cut = 'outside the frame at the side';
    if (!cut && !scrollsY && (box.top < -1 || box.bottom > H + 1)) cut = 'outside the frame at the top or bottom';
    if (cut) problems.push(`${describe(node, text)} is ${cut}`);
  }
  return problems;
}

/**
 * Run in the frame: what keeps a page from being one line, for a frame at most 100 px high. All the
 * text it shows lies on one line (every line box overlaps every other), and nothing in it can be
 * pressed or reached with the Tab key.
 */
export function oneLineProblemsInPage() {
  const problems = [];
  const shown = (el) => {
    for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    }
    return true;
  };
  const lines = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement;
    if (!node.textContent.trim() || !el || el.closest('script, style, template') || !shown(el)) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) {
      if (!(r.width > 1.5 && r.height > 1.5)) continue;
      // Shown in full height: no box that clips its overflow (an ellipsis's box squeezed by the
      // frame, say) cuts the line at its top or its foot, and the frame does not either.
      let clipped = r.top < -1 || r.bottom > innerHeight + 1;
      for (let e = el; e && e !== document.documentElement && !clipped; e = e.parentElement) {
        const cs = getComputedStyle(e);
        if (cs.overflowY === 'visible' && cs.overflowX === 'visible') continue;
        const box = e.getBoundingClientRect();
        if (r.top < box.top - 1 || r.bottom > box.bottom + 1) clipped = true;
      }
      if (clipped) problems.push(`cut at its top or foot: "${node.textContent.trim().slice(0, 30)}"`);
      else lines.push({ text: node.textContent.trim().slice(0, 30), top: r.top, bottom: r.bottom });
    }
  }
  if (!lines.length) problems.push('shows no text');
  const top = Math.max(...lines.map((l) => l.top));
  const bottom = Math.min(...lines.map((l) => l.bottom));
  if (lines.length && top >= bottom - 1) {
    const words = [...new Set(lines.map((l) => `"${l.text}" at ${Math.round(l.top)}`))].slice(0, 6).join(', ');
    problems.push(`more than one line: ${words}`);
  }
  const pressable = 'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"]), [role="button"], [role="checkbox"]';
  for (const el of document.querySelectorAll(pressable)) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && shown(el) && !el.disabled) problems.push(`something to press: ${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''} "${(el.getAttribute('aria-label') || el.textContent).trim().slice(0, 30)}"`);
  }
  return problems;
}

/**
 * Run in the frame: the element tree without text, for comparing two languages. Whether an element
 * is shown is left out: what fits (an ellipsis, chips in two rows) may differ with the length of
 * the words, and that is no difference of shape.
 */
export function structureInPage() {
  const shape = (el) => {
    const keep = ['id', 'class', 'role', 'type', 'disabled', 'aria-pressed', 'aria-checked', 'aria-expanded', 'aria-selected', 'tabindex'];
    const attrs = keep.filter((a) => el.hasAttribute(a)).map((a) => (a === 'class' ? `class=${[...el.classList].sort().join('.')}` : `${a}=${el.getAttribute(a)}`));
    const kids = [...el.children].filter((c) => !['SCRIPT', 'STYLE'].includes(c.tagName));
    return `${el.tagName.toLowerCase()}${attrs.length ? `[${attrs.join(' ')}]` : ''}${kids.length ? `{${kids.map(shape).join(',')}}` : ''}`;
  };
  return shape(document.body);
}

/** Run in the frame: what a control is called, for a screen reader, roughly as browsers compute it. */
export function controlsInPage() {
  const nameOf = (el) => {
    const label = el.getAttribute('aria-label');
    if (label && label.trim()) return label.trim();
    const by = el.getAttribute('aria-labelledby');
    if (by) return by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ').trim();
    if (el.labels && el.labels.length) return [...el.labels].map((l) => l.textContent).join(' ').trim();
    const text = el.textContent.trim();
    if (text && !['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName)) return text;
    return (el.getAttribute('title') || el.getAttribute('placeholder') || '').trim();
  };
  const selector = 'button, input, select, textarea, a[href], [tabindex], [role="button"], [role="checkbox"], [role="tab"], [role="switch"]';
  return [...document.querySelectorAll(selector)]
    .filter((el) => {
      const r = el.getBoundingClientRect();
      // What stands in a closed <details> has a size too, and is not shown.
      if (r.width === 0 || r.height === 0 || !el.checkVisibility({ visibilityProperty: true })) return false;
      return !el.disabled && el.getAttribute('tabindex') !== '-1' && !(el.tagName === 'INPUT' && el.type === 'hidden');
    })
    .map((el, i) => {
      el.dataset.checkIndex = String(i);
      return { index: i, tag: el.tagName.toLowerCase(), name: nameOf(el) };
    });
}

/** Run in the frame: the styles that show focus, for the element that has it or for one by index. */
export function focusStyleInPage(index) {
  const el = index === undefined ? document.activeElement : document.querySelector(`[data-check-index="${index}"]`);
  if (!el || el === document.body) return null;
  const cs = getComputedStyle(el);
  return {
    index: el.dataset.checkIndex ?? null,
    look: [cs.outlineStyle === 'none' ? 'none' : `${cs.outlineStyle} ${cs.outlineWidth} ${cs.outlineColor}`, cs.borderColor, cs.boxShadow, cs.backgroundColor, cs.color, cs.textDecorationLine].join(' | '),
  };
}

/**
 * Tabs through the frame from the page around it, as a person with a keyboard would. Returns the
 * problems: a control that is never reached, one without a name, one whose focus does not show.
 */
export async function keyboardProblems(board, name) {
  const frame = board.frame(name);
  const problems = [];
  const controls = await frame.evaluate(controlsInPage);
  for (const c of controls) if (!c.name) problems.push(`a ${c.tag} has no name a screen reader could say`);
  // Each control's look without focus, then with focus from the keyboard.
  await frame.evaluate(() => document.activeElement && document.activeElement.blur());
  const unfocused = {};
  for (const c of controls) unfocused[c.index] = (await frame.evaluate(focusStyleInPage, c.index)).look;
  const reached = new Set();
  await board.page.evaluate(() => document.activeElement && document.activeElement.blur());
  await board.page.evaluate(() => window.focus());
  for (let i = 0; i < controls.length + 4; i++) {
    await board.page.keyboard.press('Tab');
    const now = await frame.evaluate(focusStyleInPage);
    if (!now) {
      if (i > 0 && reached.size) break; // left the frame at its end
      continue;
    }
    if (now.index === null) continue;
    if (reached.has(now.index)) break;
    reached.add(now.index);
    if (now.look === unfocused[now.index]) problems.push(`"${controls[Number(now.index)].name}" does not show that it has the focus`);
  }
  for (const c of controls) if (!reached.has(String(c.index))) problems.push(`"${c.name || c.tag}" cannot be reached with the Tab key`);
  return problems;
}
