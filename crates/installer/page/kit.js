// What every part of the page uses: the two languages, elements, and the calls to the program.

const token = location.hash.slice(1);
/** The program shows this in a window of its own, which it closes itself (crates/installer/src/window.rs). */
export const isWindow = Boolean(globalThis.isTileeWindow);

/** Something of this tab alone that a reload does not lose. */
export const kept = {
  get(name) {
    try {
      return sessionStorage.getItem(name);
    } catch {
      return null;
    }
  },
  set(name, value) {
    try {
      sessionStorage.setItem(name, value);
    } catch {}
  },
};

export const language = {
  german: kept.get('german') === null ? (navigator.languages?.[0] ?? navigator.language ?? 'en').toLowerCase().startsWith('de') : kept.get('german') === 'true',
  is(german) {
    language.german = german;
    kept.set('german', String(german));
  },
  get name() {
    return language.german ? 'de' : 'en';
  },
};
export const t = (en, de) => (language.german ? de : en);

/** An element with these attributes and children; a string is text and never HTML, and what is false is left out. */
export function make(tag, { onclick, ...attributes } = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) if (value !== undefined && value !== false) element.setAttribute(name, value === true ? '' : value);
  if (onclick) element.addEventListener('click', onclick);
  element.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return element;
}

/** A drawing of this page's own, which says nothing that is not in the words beside it. */
export function drawn(viewBox, drawing) {
  const svg = new DOMParser().parseFromString(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" aria-hidden="true">${drawing}</svg>`, 'image/svg+xml').documentElement;
  return document.adoptNode(svg);
}

/** A picture of the program's, a link for a phone's camera. */
export const pictured = (picture, alt) => picture?.includes('<svg') && make('img', { src: `data:image/svg+xml,${encodeURIComponent(picture)}`, alt });

export const outside = (href, label, more = {}) => make('a', { href, target: '_blank', rel: 'noopener noreferrer', ...more }, label);

/** A text with its addresses as links. */
export function withLinks(text) {
  return text.split(/(https:\/\/[^\s"“”„]*[^\s"“”„.,;:)])/).map((part, n) => (n % 2 ? outside(part, part) : part));
}

export function copies(text, label = t('Copy', 'Kopieren')) {
  const button = make('button', {
    type: 'button',
    onclick: async () => {
      await navigator.clipboard.writeText(typeof text === 'function' ? text() : text);
      button.textContent = t('Copied', 'Kopiert');
      setTimeout(() => (button.textContent = label), 2000);
    },
  }, label);
  return button;
}

export async function call(name, body) {
  return fetch(`/api/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-tilee-token': token }, body: JSON.stringify(body ?? {}) });
}
export const leaves = () => navigator.sendBeacon('/api/leaves', token);

/** Asks again and again, as each answer waits for something new. `each` ends it with false, and `lost` is told when nobody answers. */
export async function listen(name, body, each, lost) {
  let failures = 0;
  for (;;) {
    try {
      const answer = await call(name, body());
      if ((await each(answer)) === false) return;
      failures = 0;
    } catch (why) {
      if (why instanceof TypeError === false) console.error(why);
      failures += 1;
      if (failures > 5) return lost?.();
      await new Promise((next) => setTimeout(next, 500));
    }
  }
}

const number = (value, digits) => new Intl.NumberFormat(language.name, { maximumFractionDigits: digits }).format(value);
export const gigabytes = (value) => `${number(value, value < 10 ? 1 : 0)} GB`;
export const size = (bytes) => (bytes < 1e9 ? `${number(Math.max(1, bytes / 1e6), 0)} MB` : gigabytes(bytes / 1e9));
export const day = (at) => new Intl.DateTimeFormat(language.name, { dateStyle: 'long' }).format(new Date(at));
export const moment = (at) => new Intl.DateTimeFormat(language.name, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(at));
/** The same in less room; nobody has to be told this year's number. */
export const shortMoment = (at) => new Intl.DateTimeFormat(language.name, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(at));

/** Whether version `a` comes after `b`; 0.8.0-rc.1 comes before 0.8.0. */
export function isLater(a, b) {
  const parts = (version) => version.split('-', 1)[0].split('.').map(Number);
  const [x, y] = [parts(a), parts(b)];
  const at = [0, 1, 2].find((n) => (x[n] ?? 0) !== (y[n] ?? 0));
  return at === undefined ? b.includes('-') && !a.includes('-') : (x[at] ?? 0) > (y[at] ?? 0);
}
