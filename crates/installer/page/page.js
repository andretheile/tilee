// The installer's page: draws what was said (crates/installer/src/talk.rs has the kinds of events) and sends the
// answers back. It holds nothing that the program does not have, so a reload shows the same.

const token = location.hash.slice(1);
const main = document.querySelector('main');

let german = (navigator.languages?.[0] ?? navigator.language ?? 'en').toLowerCase().startsWith('de');
try {
  german = sessionStorage.getItem('german') === null ? german : sessionStorage.getItem('german') === 'true';
} catch {}
const t = (en, de) => (german ? de : en);

let round = 0;
let seen = 0;
/** Whether there is a Tilee on this computer; null while that cannot be told. */
let hasTilee = null;
/** The first question of the round, while it is open: the one that has nothing before it. */
let start = null;
/** By their places in the round: the questions, to put the answers in their stead. */
let questions = new Map();
/** The step that goes on, and since when. */
let step = null;

/** An element with these attributes and children; a string is text and never HTML. */
function make(tag, { onclick, ...attributes } = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) if (value !== undefined && value !== false) element.setAttribute(name, value === true ? '' : value);
  if (onclick) element.addEventListener('click', onclick);
  element.append(...children);
  return element;
}

/** A text with its addresses as links. */
function withLinks(text) {
  return text.split(/(https:\/\/[^\s"“”„]*[^\s"“”„.,;:)])/).map((part, n) => (n % 2 ? make('a', { href: part, target: '_blank', rel: 'noopener noreferrer' }, part) : part));
}

async function call(name, body) {
  return fetch(`/api/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-tilee-token': token }, body: JSON.stringify(body ?? {}) });
}

// ---- Before and after a round.

/** What this is for now stands above everything. */
function heading() {
  if (hasTilee === null) return t('Set up or manage Tilee', 'Tilee einrichten oder verwalten');
  return hasTilee ? t('Manage Tilee', 'Tilee verwalten') : t('Set up Tilee', 'Tilee einrichten');
}

function front() {
  document.title = 'Tilee Server';
  main.replaceChildren(
    make('h1', {}, heading()),
    make(
      'p',
      {},
      t(
        'Your own Tilee, on this computer: your family uses it in the browser, on the phone too. Everything they put there stays here, so the computer has to stay switched on.',
        'Dein eigenes Tilee, auf diesem Rechner: Deine Familie benutzt es im Browser, auch auf dem Handy. Alles, was ihr dort ablegt, bleibt hier. Dafür muss der Rechner eingeschaltet bleiben.',
      ),
    ),
    make('div', { class: 'row' }, make('button', { type: 'button', class: 'first', onclick: begin }, t('Go on', 'Weiter'))),
  );
}

function begin(event) {
  event?.currentTarget?.setAttribute('disabled', '');
  void call('begin', { german });
}

function over(title, ...texts) {
  document.title = 'Tilee Server';
  main.replaceChildren(make('h1', {}, title), ...texts.map((text) => make('p', {}, text)));
}

function theEnd({ code, gone }) {
  const again = gone ? t('Set it up anew', 'Neu einrichten') : code === 0 ? t('What else you can do', 'Was du noch tun kannst') : t('Try again', 'Nochmal versuchen');
  const close = async () => {
    await call('close').catch(() => {});
    leaving = true;
    over(
      t('Done', 'Fertig'),
      t('You can close this page.', 'Du kannst diese Seite schließen.'),
      gone
        ? t('You can delete the file of Tilee Server that you downloaded, too.', 'Auch die Datei von Tilee Server, die du heruntergeladen hast, kannst du löschen.')
        : t('To invite somebody, update or change something later, open Tilee Server again: the file that you downloaded.', 'Willst du später jemanden einladen, aktualisieren oder etwas ändern, dann öffne Tilee Server noch einmal: die Datei, die du heruntergeladen hast.'),
    );
  };
  return make(
    'div',
    { class: 'row' },
    make('button', { type: 'button', class: 'first', onclick: begin }, again),
    make('button', { type: 'button', onclick: close }, t('Close', 'Schließen')),
  );
}

// ---- One event.

function draw(event, place) {
  switch (event.type) {
    case 'say': {
      const kind = { '✓': ' good', '✗': ' bad' }[event.text[0]] ?? '';
      return make('p', { class: `said${kind}` }, ...withLinks(event.text));
    }
    case 'stop':
      return make('p', { class: 'stop', role: 'alert' }, ...withLinks(event.text));
    case 'step':
      step = { element: make('div', { class: 'step goes-on' }, make('span', { class: 'mark' }), make('span', {}, event.text), make('span', { class: 'far' })), since: Date.now(), far: '' };
      return step.element;
    case 'progress':
      if (step) step.far = event.text;
      return null;
    case 'done':
    case 'failed':
      if (!step) return null;
      step.element.className = `step ${event.type}`;
      step.element.querySelector('.far').remove();
      if (event.text) step.element.append(make('pre', {}, event.text));
      step = null;
      return null;
    case 'output': {
      const before = main.lastElementChild;
      if (before?.matches('details')) {
        before.querySelector('pre').append(`\n${event.text}`);
        return null;
      }
      return make('details', { open: true }, make('summary', {}, t('What the programs say', 'Was die Programme sagen')), make('pre', {}, event.text));
    }
    case 'link':
      return link(event);
    case 'question': {
      const element = question(event, place);
      questions.set(place, { element, event });
      return element;
    }
    case 'answer':
      answered(event);
      return null;
    case 'end':
      return theEnd(event);
    default:
      return null;
  }
}

function link({ url, picture }) {
  const copy = make('button', {
    type: 'button',
    onclick: async () => {
      await navigator.clipboard.writeText(url);
      copy.textContent = t('Copied', 'Kopiert');
    },
  }, t('Copy', 'Kopieren'));
  const words = make(
    'div',
    { class: 'ways' },
    make('div', { class: 'address' }, url),
    make('div', { class: 'row' }, make('a', { class: 'button first', href: url, target: '_blank', rel: 'noopener noreferrer' }, t('Open', 'Öffnen')), copy),
  );
  const image = picture?.includes('<svg') ? [make('img', { src: `data:image/svg+xml,${encodeURIComponent(picture)}`, alt: t('The same link for the camera of a phone', 'Derselbe Link für die Kamera eines Handys') })] : [];
  return make('div', { class: 'card link' }, words, ...image);
}

/** Leaves this question and all since the start, which is the menu once there is a server. */
async function goBack(card, place) {
  for (const control of card.querySelectorAll('button, input')) control.disabled = true;
  await call('back', { round, from: place, german });
}

/** An answer's first words are its name: "At home: a small computer". */
function named(answer) {
  const [, name, rest] = /^(.+?)[.:]\s+(.+)$/s.exec(answer) ?? [null, answer, ''];
  return rest ? [make('strong', {}, name), make('span', {}, rest)] : [make('strong', {}, name)];
}

function question(event, place) {
  const send = async (text) => {
    for (const control of card.querySelectorAll('button, input')) control.disabled = true;
    await call('answer', { round, to: place, text });
  };
  const button = (label, text, first) => make('button', { type: 'button', class: first && 'first', onclick: () => void send(text) }, label);
  const title = make('h2', { id: `question-${place}` }, ...withLinks(event.text));
  const card = make('div', { class: 'card', role: 'group', 'aria-labelledby': `question-${place}` }, title);
  if (event.kind === 'choose') {
    card.append(
      make('div', { class: 'answers' }, ...event.answers.map((answer, n) => make('button', { type: 'button', onclick: () => void send(String(n + 1)) }, ...named(answer)))),
    );
  } else if (event.kind === 'yes') {
    card.append(make('div', { class: 'row' }, button(t('Yes', 'Ja'), 'y', event.default !== 'n'), button(t('No', 'Nein'), 'n', event.default === 'n')));
  } else if (event.kind === 'next') {
    title.remove();
    card.removeAttribute('aria-labelledby');
    card.append(make('div', { class: 'row' }, button(event.text, '', true)));
  } else {
    const input = make('input', { type: event.kind === 'secret' ? 'password' : 'text', 'aria-labelledby': `question-${place}`, value: event.default ?? '', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false' });
    const form = make('form', { class: 'answers' }, input, make('div', { class: 'row' }, make('button', { type: 'submit', class: 'first' }, t('Go on', 'Weiter'))));
    form.addEventListener('submit', (submitted) => {
      submitted.preventDefault();
      void send(input.value);
    });
    card.append(form);
  }
  if (event.back === false) start = { card, place };
  if (event.back) card.append(make('button', { type: 'button', class: 'back', onclick: () => void goBack(card, place) }, t('Back to the start', 'Zurück zum Anfang')));
  return card;
}

/** The question makes room for one line that says what was answered. */
function answered({ to, text }) {
  const asked = questions.get(to);
  if (!asked) return;
  const { element, event } = asked;
  if (start?.place === to) start = null;
  if (event.kind === 'next') return element.remove();
  const said = {
    choose: () => /^(.+?)([.:]\s|$)/s.exec(event.answers[Number(text) - 1] ?? '')?.[1] ?? '',
    yes: () => (text === 'n' ? t('No', 'Nein') : t('Yes', 'Ja')),
    secret: () => '••••••••',
  }[event.kind];
  element.replaceWith(make('p', { class: 'answered' }, `${event.text} `, make('strong', {}, said ? said() : text)));
}

// ---- The conversation as it goes on.

function show(news) {
  if (news.round !== round || (news.round > 0 && seen === 0)) {
    round = news.round;
    seen = 0;
    questions = new Map();
    step = null;
    start = null;
    main.replaceChildren(make('h1', {}, heading()));
  }
  if (news.round > 0 && news.hasTilee !== hasTilee) {
    hasTilee = news.hasTilee;
    main.querySelector('h1').textContent = heading();
  }
  let last = null;
  for (const event of news.events) {
    const element = draw(event, seen);
    seen += 1;
    if (!element) continue;
    main.append(element);
    last = element;
  }
  if (!last) return;
  last.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  const open = last.matches('.card:not(.link)') ? last.querySelector('input, button:not(.back)') : null;
  open?.focus({ preventScroll: true });
  // Somebody who does something else meanwhile sees in the tab that it is their turn.
  document.title = open ? `${t('Your turn', 'Du bist dran')} (Tilee Server)` : 'Tilee Server';
}

let leaving = false;
async function listen() {
  let failures = 0;
  while (!leaving) {
    try {
      const answer = await call('news', { round, seen });
      if (answer.status === 401 || answer.status === 403) return over(t('This page is from an earlier time. Open Tilee Server again.', 'Diese Seite ist von einem früheren Mal. Öffne Tilee Server noch einmal.'));
      show(await answer.json());
      failures = 0;
    } catch {
      failures += 1;
      if (failures > 5 && !leaving) return over(t('Tilee Server was closed. Open it again to go on.', 'Tilee Server wurde beendet. Öffne es noch einmal, um weiterzumachen.'));
      await new Promise((next) => setTimeout(next, 500));
    }
  }
}

setInterval(() => {
  if (!step) return;
  const seconds = Math.round((Date.now() - step.since) / 1000);
  const time = seconds < 60 ? '' : t(`${Math.floor(seconds / 60)} min`, `${Math.floor(seconds / 60)} Min.`);
  step.element.querySelector('.far').replaceChildren(...[step.far, time].filter(Boolean).map((fact) => make('span', {}, fact)));
}, 1000);

addEventListener('pagehide', () => navigator.sendBeacon('/api/leaves', token));

function drawLanguages() {
  document.documentElement.lang = german ? 'de' : 'en';
  for (const button of document.querySelectorAll('[data-language]')) button.setAttribute('aria-pressed', String((button.dataset.language === 'de') === german));
}
for (const button of document.querySelectorAll('[data-language]')) {
  button.addEventListener('click', () => {
    german = button.dataset.language === 'de';
    try {
      sessionStorage.setItem('german', String(german));
    } catch {}
    drawLanguages();
    // What goes on stays in its language and the next round begins in this one. The menu itself changes at once.
    if (round === 0) front();
    else if (start) void goBack(start.card, start.place);
  });
}

/** There is nothing to explain to somebody whose Tilee is there: its menu is what they came for. */
async function open() {
  const looks = call('looks').then((answer) => answer.json()).catch(() => ({ hasTilee: null }));
  const patience = new Promise((done) => setTimeout(done, 5000, { hasTilee: null }));
  ({ hasTilee } = await Promise.race([looks, patience]));
  if (round > 0) return;
  front();
  if (hasTilee) begin();
}

drawLanguages();
void open();
void listen();
