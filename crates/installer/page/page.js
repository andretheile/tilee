// The page: its tabs, which of them is shown, and what goes on in it. It holds nothing that the program does not have, so a
// reload shows the same. One thing is done at a time, as a conversation in the tab where somebody began it.

import { Conversation } from './conversation.js';
import { call, isWindow, kept, language, leaves, listen, make, t } from './kit.js';
import { isInBackground, Logs, PANELS } from './panels.js';
import { chosen, front, Stages } from './setup.js';

const main = document.querySelector('main');
const nav = document.querySelector('nav');

/** What the parts of the page know and can do. */
const app = {
  /** Known in crates/installer/src/look.rs. */
  known: { docker: null, hasTilee: null, state: null, cannotSay: false },
  program: '0.0.0',
  bringsAi: false,
  dockerStarts: true,
  /** This computer's in the network at home, when Tilee opens at one that it no longer has. */
  newAddress: null,
  /** How Docker Desktop starts, where that is known. */
  desktop: null,
  /** On a Windows: the Tilee that is in Docker Desktop, or a new one, can do without that; and one that moved left all of it there. */
  canLeaveDesktop: false,
  hasOwnLinux: false,
  hasLeftOne: false,
  backups: null,
  /** Somebody is changing the settings, and nothing may be drawn over that. */
  isTyping: false,
  get isBusy() {
    return conversation.running;
  },
  /** Has the program do this; the tab that is shown is where it goes on. */
  async begin(does, words = []) {
    if (conversation.running) return;
    begunIn = shown;
    notice = null;
    for (const button of document.querySelectorAll('[data-does]')) button.disabled = true;
    const answer = await call('begin', { german: language.german, does, with: words }).catch(() => null);
    if (answer?.ok) return;
    begunIn = null;
    drawnOf = null;
    draws();
  },
  /** A button that begins something, with `off` as the reason when it cannot. */
  button(label, does, words = [], { off, ...more } = {}) {
    const isOff = off || (conversation.running && t('Something else is still running.', 'Gerade läuft noch etwas anderes.'));
    return make('button', { type: 'button', 'data-does': does, disabled: Boolean(isOff), title: isOff || undefined, onclick: () => void app.begin(does, words), ...more }, label);
  },
  goes(tab) {
    wanted = tab;
    notice = null;
    app.isTyping = false;
    keepsTab();
    draws();
    main.scrollTop = 0;
    main.focus({ preventScroll: true });
  },
};

// ---- Which tab is shown

/** What the address says, or somebody pressed last. */
let wanted = new URLSearchParams(location.search).get('tab');
/** The one that is shown, whether it has a name in the list or not. */
let shown = 'looking';
let logs = null;
/** What the shown panel was drawn from. */
let drawnOf = null;

function keepsTab() {
  const query = wanted ? `?tab=${wanted}` : '';
  history.replaceState(null, '', `${location.pathname}${query}${location.hash}`);
}

const isSetUp = () => Boolean(app.known.state?.runs) || app.known.cannotSay;
/** A setting up goes on for which there is no other tab yet. */
const isSettingUp = () => round !== null && conversation.task.does === '' && !wasSetUp;

function tabs() {
  const { docker, hasTilee, state, cannotSay } = app.known;
  if (cannotSay) return ['overview', 'backups', 'logs'];
  if (state?.runs) return ['setup', ...Object.keys(PANELS)];
  if (isSettingUp() || docker === 'nothing' || hasTilee === false || state) return ['setup', ...(conversation.events.some((event) => event.of === 'start') || state ? ['logs'] : [])];
  return [];
}

/** The tab, or what stands there while there is none: `looking` for a moment, or `docker` when that does not run. */
function tabNow() {
  const all = tabs();
  if (all.includes(wanted)) return wanted;
  if (all.length > 0) return isSetUp() ? 'overview' : 'setup';
  if (round !== null) return 'docker';
  return ['stopped', 'not-allowed'].includes(app.known.docker) ? 'docker' : 'looking';
}

// ---- What goes on

/** The tab that something was begun in. */
let begunIn = null;
/** What goes on, or has ended and is still shown: its element, and its tab. */
let round = null;
let wasSetUp = false;
/** What came of something that has ended by itself, above the tab: its words, and whether it went well. */
let notice = null;

const TITLES = {
  setup: () => t('Change how people open Tilee', 'Ändern, wie alle Tilee öffnen'),
  check: () => t('Check everything', 'Alles prüfen'),
  own: () => t('Your own account', 'Dein eigenes Konto'),
  invite: () => t('Invite somebody', 'Jemanden einladen'),
  password: ([who]) => t(`A new password for ${who}`, `Ein neues Passwort für ${who}`),
  suspend: ([who]) => t(`Suspend ${who}`, `${who} sperren`),
  unsuspend: ([who]) => t(`Unsuspend ${who}`, `${who} entsperren`),
  ai: ([who]) => t(`An AI key for ${who}`, `Ein KI-Schlüssel für ${who}`),
  computer: ([does]) => (does === 'remove' ? t('Remove the AI', 'Die KI entfernen') : t('This computer as the AI', 'Dieser Rechner als KI')),
  set: () => t('Save the settings', 'Einstellungen speichern'),
  start: () => t('Start Tilee', 'Tilee starten'),
  stop: () => t('Stop Tilee', 'Tilee anhalten'),
  restart: () => t('Restart Tilee', 'Tilee neu starten'),
  update: () => t('Update Tilee', 'Tilee aktualisieren'),
  backup: () => t('Back up', 'Sichern'),
  restore: () => t('Bring a backup back', 'Eine Sicherung zurückholen'),
  copies: () => t('Copies in another place', 'Kopien an einem anderen Ort'),
  remove: () => t('Remove Tilee', 'Tilee entfernen'),
  move: () => t('Move out of Docker Desktop', 'Aus Docker Desktop umziehen'),
  left: () => t('Delete it in Docker Desktop', 'In Docker Desktop löschen'),
  docker: ([how]) => (how ? t('Docker in the background', 'Docker im Hintergrund') : t('Start Docker', 'Docker starten')),
};
const TAB_OF = { setup: 'setup', own: 'setup', invite: 'people', password: 'people', suspend: 'people', unsuspend: 'people', ai: 'people', computer: 'ai', set: 'settings', remove: 'settings', move: 'settings', backup: 'backups', restore: 'backups', copies: 'backups' };
/** These have nothing to read at their end that a line does not say. */
const BRIEF = new Set(['backup', 'docker', 'restart', 'set', 'start', 'stop', 'suspend', 'unsuspend']);

const conversation = new Conversation((event, place, news) => {
  if (event.type === 'begin') return beginsRound(news);
  const { stages } = round;
  if (!stages) return place;
  if (event.type === 'stage') return stages.enters(event.of);
  if (event.type === 'answer' && conversation.events[event.to].kind !== 'next') stages.answered(conversation.said(event.to, event.text ?? ''));
  // An older program says no stages: then it is a conversation like any other.
  if (event.type === 'question' && 'back' in event && !conversation.events.some((one) => one.type === 'stage')) {
    const talk = make('div', { class: 'talk' }, ...place.childNodes);
    stages.element.replaceWith(talk);
    round.element.classList.remove('staged');
    round.stages = null;
    return talk;
  }
  return place;
});

function beginsRound({ round: number, running, does, with: words }) {
  wasSetUp = isSetUp();
  const isFirst = does === '' && !wasSetUp;
  const stages = isFirst ? new Stages(app) : null;
  const talk = stages ? stages.enters('docker') : make('div', { class: 'talk' });
  const title = isFirst ? t('Set up Tilee', 'Tilee einrichten') : (TITLES[does]?.(words) ?? t('Your Tilee', 'Dein Tilee'));
  const where = kept.get('begun')?.split(' ');
  // After a reload it goes on where it was begun.
  const tab = begunIn ?? (where?.[0] === String(number) ? where[1] : (TAB_OF[does] ?? (isFirst ? 'setup' : 'overview')));
  kept.set('begun', `${number} ${tab}`);
  round = { number, tab, stages, element: make('section', { class: stages ? 'round staged' : 'round' }, make('h1', {}, title), stages?.element ?? talk) };
  if (running && (tab === 'setup' || PANELS[tab])) wanted ??= tab;
  begunIn = null;
  return talk;
}

/** Whoever has seen how it ended goes back to the tab. */
function putsAway(tab) {
  kept.set('seen', String(round.number));
  round = null;
  drawnOf = null;
  void looksForBackups();
  if (tab) app.goes(tab);
  else draws();
}

function ends() {
  const { code, gone, left } = conversation.end;
  const { does, with: words } = conversation.task;
  if (kept.get('seen') === String(round.number) || left) return putsAway();
  if (code === 0 && BRIEF.has(does) && !conversation.hasLink) {
    notice = does === 'docker' && words.length === 0 ? null : { text: conversation.lastWords };
    return putsAway();
  }
  const again = make('button', { type: 'button', class: 'first', onclick: () => void app.begin(gone ? '' : does, words) }, gone ? t('Set up Tilee again', 'Tilee neu einrichten') : t('Try again', 'Noch einmal versuchen'));
  const row = make('div', { class: 'row' });
  if (gone) {
    const file = t('You can also delete the Tilee Server file that you downloaded.', 'Du kannst auch die heruntergeladene Datei von Tilee Server löschen.');
    round.element.append(make('p', {}, file));
    again.className = '';
    const close = async () => {
      leaving = true;
      await call('close').catch(() => {});
      over(t('Done', 'Fertig'), t('You can close this page.', 'Du kannst diese Seite schließen.'));
    };
    row.append(make('button', { type: 'button', class: 'first', onclick: () => void close() }, t('Close', 'Schließen')), again);
  } else if (code !== 0) {
    row.append(again, make('button', { type: 'button', onclick: () => putsAway() }, t('Back', 'Zurück')));
  } else {
    const isFirst = does === '' && !wasSetUp;
    // After a link, that is what to press.
    const done = isFirst ? t('To the overview', 'Zur Übersicht') : t('Done', 'Fertig');
    row.append(make('button', { type: 'button', class: !conversation.hasLink && 'first', onclick: () => putsAway(isFirst ? 'overview' : undefined) }, done));
  }
  round.element.append(row);
}

function show(news) {
  const before = shown;
  const last = conversation.takes(news);
  if (conversation.end && round && !round.isOver) {
    round.isOver = true;
    ends();
  }
  draws();
  if (!last || !round || round.tab !== shown) return title();
  if (before === shown) last.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  if (last.matches('.question')) last.querySelector('input, button:not(.quiet)')?.focus({ preventScroll: true });
  title();
}

/** Somebody who does something else meanwhile sees in the tab that it is their turn. */
function title() {
  const isTheirs = conversation.running && (conversation.open || conversation.events.at(-1)?.type === 'link');
  document.title = isTheirs ? `${t('Your turn', 'Du bist dran')} (Tilee Server)` : 'Tilee Server';
}

// ---- Drawing it

function draws() {
  if (leaving) return;
  // What was begun somewhere that is no longer there is shown where it can be.
  shown = tabNow();
  const all = tabs();
  if (round && !all.includes(round.tab)) round.tab = shown;
  if (shown !== 'logs' && logs) {
    logs.rests();
    logs = null;
  }
  drawsTabs(all);
  drawsStay();
  if (round && round.tab === shown) return puts(round.element);
  if (shown === 'logs') {
    if (logs) return logs.updates();
    logs = new Logs(app);
    return puts(logs.element);
  }
  const { draw, of } = panelOf(shown);
  const facts = JSON.stringify([shown, language.german, conversation.running, notice, of(app)]);
  if (facts === drawnOf || (app.isTyping && drawnOf?.startsWith(JSON.stringify([shown, language.german]).slice(0, -1)) && !conversation.running)) return;
  const open = [...main.querySelectorAll('details[open][id]')].map((one) => one.id);
  const focus = main.contains(document.activeElement) && document.activeElement !== main ? [...main.querySelectorAll('button, a, input, select, summary')].indexOf(document.activeElement) : -1;
  puts(make('div', { class: 'panel' }, notice && make('p', { class: 'notice', role: 'status' }, notice.text), draw(app)), facts);
  for (const id of open) document.getElementById(id)?.setAttribute('open', '');
  if (focus >= 0) main.querySelectorAll('button, a, input, select, summary')[focus]?.focus({ preventScroll: true });
}
function puts(element, facts = null) {
  drawnOf = facts;
  if (main.firstElementChild !== element) main.replaceChildren(element);
}

function panelOf(tab) {
  if (tab === 'setup') return { of: () => [app.known, app.bringsAi, app.canLeaveDesktop], draw: () => (app.known.state?.runs ? chosen(app) : front(app, Boolean(app.known.state))) };
  if (tab === 'docker') return { of: () => [app.known.docker, app.desktop, app.canLeaveDesktop], draw: withoutDocker };
  if (tab === 'looking' || !PANELS[tab]) return { of: () => [app.known.docker], draw: () => [make('p', { class: 'hint looking', role: 'status' }, t('Checking your Tilee …', 'Prüfe dein Tilee …'))] };
  return PANELS[tab];
}

/** Docker has all of it, so nothing can be said before it runs. */
function withoutDocker() {
  const isRefused = app.known.docker === 'not-allowed';
  const canStay = !isRefused && app.desktop && !isInBackground(app.desktop);
  return [
    make('h1', {}, isRefused ? t('Your account can’t use Docker', 'Dein Konto darf Docker nicht benutzen') : t('Docker isn’t running', 'Docker läuft nicht')),
    make('p', { class: 'lead' }, t('Tilee runs inside Docker. Until Docker runs, nobody can open Tilee.', 'Tilee läuft in Docker. Bis Docker läuft, kann niemand Tilee öffnen.')),
    make(
      'div',
      { class: 'row' },
      app.button(isRefused ? t('Go on', 'Weiter') : t('Start Docker', 'Docker starten'), 'docker', [], { class: 'first' }),
      canStay && app.button(t('Start Docker and always in the background', 'Docker starten, künftig immer im Hintergrund'), 'docker', ['background']),
    ),
    canStay && make('p', { class: 'hint' }, t('In the background, Docker starts by itself when you sign in to this computer. Its window stays closed.', 'Im Hintergrund startet Docker von selbst, wenn du dich an diesem Rechner anmeldest. Sein Fenster bleibt zu.')),
    ...(app.canLeaveDesktop
      ? [
          make('p', { class: 'hint' }, t('A new Tilee doesn’t need Docker Desktop.', 'Ein neues Tilee braucht kein Docker Desktop.')),
          make('div', { class: 'row' }, app.button(t('Set up a new Tilee without Docker Desktop', 'Neues Tilee ohne Docker Desktop einrichten'), '', ['linux'])),
        ]
      : []),
  ];
}

function drawsTabs(all) {
  document.body.classList.toggle('without-tabs', all.length < 2);
  const names = all.length < 2 ? [] : all;
  const entries = names.map((tab) => {
    const goesOn = round?.tab === tab && !round.isOver;
    const state = goesOn && (conversation.open ? t('your turn', 'du bist dran') : t('in progress', 'läuft'));
    return { tab, name: tab === 'setup' ? t('Set up', 'Einrichten') : PANELS[tab].name(), state, mark: goesOn && (conversation.open ? 'theirs' : 'goes-on') };
  });
  const facts = JSON.stringify([entries, shown]);
  if (nav.dataset.facts === facts) return;
  nav.dataset.facts = facts;
  const hadFocus = nav.contains(document.activeElement);
  nav.setAttribute('aria-label', 'Tilee Server');
  nav.replaceChildren(
    ...entries.map(({ tab, name, state, mark }) =>
      make('button', { type: 'button', 'data-tab': tab, 'aria-current': tab === shown && 'page', onclick: () => app.goes(tab) }, make('span', {}, name), mark && make('span', { class: `mark ${mark}`, role: 'img', 'aria-label': state })),
    ),
  );
  const current = nav.querySelector('[aria-current]');
  if (hadFocus) current?.focus({ preventScroll: true });
  // On a narrow window they stand beside each other, and do not all fit.
  if (current && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = current.offsetLeft - (nav.clientWidth - current.offsetWidth) / 2;
}

/** Whoever takes the tab for a leftover closes it in the middle of things. A window comes back by itself. */
function drawsStay() {
  const line = document.querySelector('.stay');
  line.hidden = !conversation.isAtWork;
  line.textContent = isWindow
    ? t('You can minimise this window. Tilee Server keeps working and comes back when it needs you.', 'Du kannst dieses Fenster minimieren. Tilee Server macht weiter und meldet sich, wenn du dran bist.')
    : t(
        'Leave this page open until everything is done. If it closes, open Tilee Server again. It then goes on where it was.',
        'Lass diese Seite offen, bis alles fertig ist. Geht sie zu, dann öffne Tilee Server noch einmal. Es macht weiter, wo es war.',
      );
}

function over(title, ...texts) {
  leaving = true;
  document.title = 'Tilee Server';
  nav.replaceChildren();
  document.body.classList.add('without-tabs');
  document.querySelector('.stay').hidden = true;
  main.replaceChildren(make('div', { class: 'panel' }, make('h1', {}, title), texts.map((text) => make('p', { class: 'lead' }, text))));
}

// ---- What the program says

let leaving = false;
let number = -1;
const isRefused = ({ status }) => status === 401 || status === 403;

async function looksForBackups() {
  const answer = await call('backups').catch(() => null);
  if (answer?.status !== 200) return;
  app.backups = await answer.json();
  draws();
}

function listens() {
  void listen(
    'state',
    () => ({ seen: Math.max(0, number) }),
    async (answer) => {
      if (leaving || isRefused(answer)) return false;
      const { known, number: now, ...about } = await answer.json();
      number = now;
      Object.assign(app, about, { known });
      draws();
      return true;
    },
  );
  void listen(
    'news',
    () => ({ round: conversation.round, seen: conversation.events.length }),
    async (answer) => {
      if (leaving) return false;
      if (isRefused(answer)) {
        over(t('This page is out of date. Open Tilee Server again.', 'Diese Seite ist veraltet. Öffne Tilee Server noch einmal.'));
        return false;
      }
      show(await answer.json());
      return true;
    },
    () => leaving || over(t('Tilee Server was closed. Open it again to continue.', 'Tilee Server wurde beendet. Öffne es noch einmal, um weiterzumachen.')),
  );
}

setInterval(() => conversation.ticks(), 1000);

// The browser asks whether that is meant.
addEventListener('beforeunload', (event) => {
  if (conversation.isAtWork && !leaving) event.preventDefault();
});
addEventListener('pagehide', leaves);

function drawsLanguages() {
  document.documentElement.lang = language.name;
  for (const button of document.querySelectorAll('[data-language]')) button.setAttribute('aria-pressed', String((button.dataset.language === 'de') === language.german));
}
for (const button of document.querySelectorAll('[data-language]')) {
  button.addEventListener('click', () => {
    language.is(button.dataset.language === 'de');
    drawsLanguages();
    logs?.rests();
    logs = null;
    // What goes on stays in its language, and what is begun next is in this one. A first question changes at once.
    if (conversation.open?.isFirst) void conversation.back(false);
    draws();
  });
}

drawsLanguages();
draws();
listens();
void looksForBackups();
