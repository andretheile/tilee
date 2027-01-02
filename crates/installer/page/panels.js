// The tabs of a Tilee that is set up: how it is, its people, the AI, backups, what its programs write, and its settings.
// Each is drawn from what is known (Known in crates/installer/src/look.rs) and has nothing of its own but what somebody
// types just now.

import { call, copies, day, gigabytes, isLater, language, listen, make, moment, outside, pictured, shortMoment, size, t } from './kit.js';
import { hasBoards } from './setup.js';

const settingsOnPage = (state, entry) => `${state.url}/settings/${entry}`;
const admins = (state) => (state.settings.ADMINS ?? '').split(/[, ]+/).filter(Boolean);
const people = (state) => (state.people ?? []).filter((one) => one.is !== 'page' && one.state !== 'deleting');
/** "Ann (ann)", or the user name alone where there is no other. */
const called = ({ handle, name }) => (name && name.toLowerCase() !== handle ? `${name} (${handle})` : handle);

// ---- How it is

const DAY = 24 * 3600 * 1000;
const RUNS = {
  yes: () => t('Your Tilee runs', 'Dein Tilee läuft'),
  starting: () => t('Your Tilee is starting', 'Dein Tilee startet gerade'),
  stopped: () => t('Your Tilee is stopped', 'Dein Tilee ist angehalten'),
  no: () => t('Your Tilee doesn’t answer', 'Dein Tilee antwortet nicht'),
};

/** Whether Docker Desktop starts by itself and keeps its window closed (Starts in crates/installer/src/computer.rs). */
export const isInBackground = ({ byItself, withWindow }) => byItself && !withWindow;

function whatDockerDoes({ byItself, withWindow }) {
  if (byItself) return t('Docker opens its window every time it starts.', 'Docker öffnet bei jedem Start sein Fenster.');
  return withWindow
    ? t('Docker doesn’t start with this computer and opens its window every time. Your Tilee runs only after somebody starts Docker.', 'Docker startet nicht mit diesem Rechner und öffnet jedes Mal sein Fenster. Dein Tilee läuft erst, wenn jemand Docker startet.')
    : t('Docker doesn’t start with this computer. Your Tilee runs only after somebody starts Docker.', 'Docker startet nicht mit diesem Rechner. Dein Tilee läuft erst, wenn jemand Docker startet.');
}

/** What somebody should do something about, each with the way to do it. */
function toDo(app) {
  const { state } = app.known;
  const todo = [];
  const says = (text, ...actions) => todo.push(make('li', {}, make('p', {}, text), ...actions));
  if (state.runs === 'no') says(t('The server has a problem. The logs show the reason.', 'Der Server hat ein Problem. Die Protokolle zeigen den Grund.'), app.button(t('Restart', 'Neu starten'), 'restart'));
  if (state.awaits) says(t(`You have no account yet, ${state.awaits}.`, `Du hast noch kein Konto, ${state.awaits}.`), app.button(t('Show my link', 'Meinen Link zeigen'), 'own'));
  if (app.newAddress) {
    says(
      t(`This computer has a new address in your home network: ${app.newAddress}. Nobody can open Tilee at the old one. In your router, you can set that this computer always gets the same address.`, `Dieser Rechner hat in deinem Heimnetz eine neue Adresse: ${app.newAddress}. Unter der alten kann niemand Tilee öffnen. In deinem Router kannst du einstellen, dass dieser Rechner immer die gleiche Adresse bekommt.`),
      app.button(t('Use the new address', 'Neue Adresse verwenden'), 'address'),
    );
  }
  if (state.reached === 'signed-out') says(t('Tailscale no longer knows this computer. Nobody can open Tilee from outside.', 'Tailscale kennt diesen Rechner nicht mehr. Von außen kann niemand Tilee öffnen.'), app.button(t('Sign in again', 'Neu anmelden'), 'setup'));
  if (state.reached === 'no') says(t('It seems that nobody can open Tilee right now.', 'Gerade kann offenbar niemand Tilee öffnen.'), app.button(t('Find the reason', 'Ursache suchen'), 'check'));
  if (state.newest) says(t(`Version ${state.newest} is available. Updating makes a backup first.`, `Version ${state.newest} ist verfügbar. Vor dem Aktualisieren wird gesichert.`), app.button(t('Update', 'Aktualisieren'), 'update'));
  if (state.models?.length === 0 && !hasBoards(state)) says(t('The chat has no AI yet. Until then nobody gets an answer there.', 'Der Chat hat noch keine KI. Bis dahin bekommt dort niemand eine Antwort.'), make('button', { type: 'button', onclick: () => app.goes('ai') }, t('Choose an AI', 'KI wählen')));
  if (state.runs === 'yes' && !state.makes && hasBoards(state)) says(t('Workspaces can’t be made or started right now.', 'Arbeitsbereiche lassen sich gerade nicht anlegen oder starten.'), app.button(t('Restart', 'Neu starten'), 'restart'));
  if (state.ends) {
    says(
      t(`Nobody can open Tilee any more after ${day(state.ends)}. At Tailscale, press the three dots beside “tilee” and choose “Disable key expiry”.`, `Nach dem ${day(state.ends)} kann niemand mehr Tilee öffnen. Drücke bei Tailscale auf die drei Punkte neben „tilee“ und wähle „Disable key expiry“.`),
      outside('https://login.tailscale.com/admin/machines', t('Open Tailscale', 'Tailscale öffnen'), { class: 'button' }),
    );
  }
  if (app.desktop && !isInBackground(app.desktop)) {
    says(whatDockerDoes(app.desktop), app.button(t('Keep Docker in the background', 'Docker im Hintergrund halten'), 'docker', ['background']), app.canLeaveDesktop && app.button(t('Move out of Docker Desktop', 'Aus Docker Desktop umziehen'), 'move'));
  }
  if (app.hasLeftOne) {
    says(
      t('Your Tilee moved out of Docker Desktop. The old one is still there. Check that everything is here, then delete the old one.', 'Dein Tilee ist aus Docker Desktop umgezogen. Das alte liegt noch dort. Prüfe, ob hier alles da ist, und lösche dann das alte.'),
      app.button(t('Delete it there', 'Dort löschen'), 'left'),
    );
  }
  if (!app.desktop && !app.dockerStarts) says(t('Docker doesn’t start with this computer. In Docker Desktop, open Settings, General and switch on “Start Docker Desktop when you sign in to your computer”.', 'Docker startet nicht mit diesem Rechner. Öffne in Docker Desktop Settings, General und schalte „Start Docker Desktop when you sign in to your computer“ ein.'));
  if (state.disk.size > 0 && state.disk.free < 10) says(t(`Docker has only ${gigabytes(state.disk.free)} of space left.`, `Docker hat nur noch ${gigabytes(state.disk.free)} Platz.`));
  const last = app.backups?.files[0];
  if (app.backups && people(state).length > 0 && (!last || Date.now() - new Date(last.at) > 30 * DAY)) {
    says(last ? t(`The last backup is from ${day(last.at)}.`, `Die letzte Sicherung ist vom ${day(last.at)}.`) : t('There is no backup yet.', 'Es gibt noch keine Sicherung.'), app.button(t('Back up now', 'Jetzt sichern'), 'backup'));
  }
  return todo;
}

/** "120 of 500 GB free" */
const free = (some, all) => t(`${gigabytes(some).replace(' GB', '')} of ${gigabytes(all)} free`, `${gigabytes(some).replace(' GB', '')} von ${gigabytes(all)} frei`);

function overview(app) {
  const { state } = app.known;
  const todo = toDo(app);
  const last = app.backups?.files[0];
  const awake = Object.values(state.workspaces).filter((one) => one === 'running').length;
  const fact = (name, value) => value && make('div', {}, make('dt', {}, name), make('dd', {}, value));
  return [
    make('h1', { class: `runs ${state.runs}` }, RUNS[state.runs]?.() ?? ''),
    state.runs === 'stopped' &&
      make('p', { class: 'lead' }, t('Nobody can open it until you start it.', 'Niemand kann es öffnen, bis du es startest.')),
    state.runs === 'stopped'
      ? make('div', { class: 'row' }, app.button(t('Start', 'Starten'), 'start', [], { class: 'first' }))
      : make(
          'section',
          { class: 'card link' },
          make('div', { class: 'ways' }, make('div', { class: 'address' }, state.url), make('div', { class: 'row' }, outside(state.url, t('Open', 'Öffnen'), { class: 'button first' }), copies(state.url))),
          state.url.startsWith('http://localhost:') ? null : pictured(state.picture, t('The address for the camera of a phone', 'Die Adresse für die Kamera eines Handys')),
        ),
    todo.length > 0 && make('section', {}, make('h2', {}, t('For you to do', 'Für dich zu tun')), make('ul', { class: 'rows' }, todo)),
    make(
      'dl',
      { class: 'facts' },
      state.people && fact(t('People', 'Personen'), hasBoards(state) ? t(`${people(state).length}, ${awake} active`, `${people(state).length}, ${awake} aktiv`) : String(people(state).length)),
      state.disk.size > 0 && fact(t('Disk space', 'Speicherplatz'), free(state.disk.free, state.disk.size)),
      state.memory.size > 0 && fact(t('Memory', 'Arbeitsspeicher'), free(state.memory.free / 1024, state.memory.size / 1024)),
      last && fact(t('Last backup', 'Letzte Sicherung'), shortMoment(last.at)),
      fact('Version', state.version),
    ),
    state.runs !== 'stopped' &&
      make(
        'div',
        { class: 'row' },
        app.button(t('Check everything', 'Alles prüfen'), 'check'),
        app.button(t('Restart', 'Neu starten'), 'restart'),
        app.button(t('Stop', 'Anhalten'), 'stop'),
      ),
  ];
}

/** Of a program that is older than these tabs: its menu does what it can. */
function menu(app) {
  return [
    make('h1', {}, t('Your Tilee', 'Dein Tilee')),
    make('p', { class: 'lead' }, t('This page needs the newest version of Tilee. It is downloaded as soon as this computer is connected to the internet. Until then you can do the most important things here.', 'Diese Seite braucht die neueste Version von Tilee. Sie wird geholt, sobald dieser Rechner mit dem Internet verbunden ist. Bis dahin geht hier das Wichtigste.')),
    make('div', { class: 'row' }, app.button(t('Go on', 'Weiter'), '', [], { class: 'first' })),
  ];
}

// ---- Its people

/** Without it nothing can be said about them, nor done. */
function needsServer(title, app) {
  const isStopped = app.known.state.runs === 'stopped';
  return [
    make('h1', {}, title),
    make('p', { class: 'lead' }, isStopped ? t('Tilee is stopped. Start it to see this.', 'Tilee ist angehalten. Starte es, um das zu sehen.') : t('Tilee doesn’t answer yet.', 'Tilee antwortet noch nicht.')),
    isStopped && make('div', { class: 'row' }, app.button(t('Start', 'Starten'), 'start', [], { class: 'first' })),
  ];
}

function peopleTab(app) {
  const { state } = app.known;
  const title = t('People', 'Personen');
  if (!state.people) return needsServer(title, app);
  const all = people(state);
  const row = (one) => {
    const isAdmin = admins(state).includes(one.handle);
    const isSuspended = one.state === 'suspended';
    const workspace = { running: t('active', 'aktiv'), exited: t('asleep', 'schläft') }[state.workspaces[one.handle]];
    const about = [isAdmin && t('admin', 'Admin'), isSuspended ? t('suspended', 'gesperrt') : workspace].filter(Boolean).join(', ');
    return make(
      'li',
      {},
      make(
        'details',
        { id: `person-${one.handle}`, class: isSuspended && 'off' },
        make('summary', {}, make('strong', {}, called(one)), make('span', {}, about)),
        make(
          'div',
          { class: 'row' },
          app.button(t('Link for a new password', 'Link für ein neues Passwort'), 'password', [one.handle]),
          !isSuspended && hasBoards(state) && app.button(t('Enter an AI key', 'KI-Schlüssel eintragen'), 'ai', [one.handle]),
          !isAdmin && (isSuspended ? app.button(t('Unsuspend', 'Entsperren'), 'unsuspend', [one.handle]) : app.button(t('Suspend', 'Sperren'), 'suspend', [one.handle])),
        ),
      ),
    );
  };
  return [
    make('h1', {}, title),
    make('div', { class: 'row' }, app.button(t('Invite somebody', 'Jemanden einladen'), 'invite', [], { class: 'first' })),
    all.length > 0 ? make('ul', { class: 'rows people' }, all.map(row)) : make('p', { class: 'hint' }, t('Nobody has an account here yet.', 'Hier hat noch niemand ein Konto.')),
    make('p', { class: 'hint' }, t('You find open invitations and email addresses on the page, and delete accounts there: ', 'Offene Einladungen und E-Mail-Adressen findest du auf der Seite. Dort löschst du auch Konten: '), outside(settingsOnPage(state, 'accounts'), t('Settings, Accounts', 'Einstellungen, Konten'))),
  ];
}

// ---- The AI

function ai(app) {
  const { state } = app.known;
  const title = t('AI', 'KI');
  if (state.runs !== 'yes') return needsServer(title, app);
  const models = state.models ?? [];
  const where = ({ on, computer }) => (on === 'computer' ? t(`on the computer ${computer}`, `auf dem Rechner ${computer}`) : on === 'provider' ? t('at a provider', 'bei einem Anbieter') : t('on this server', 'auf diesem Server'));
  const row = (model) =>
    make(
      'li',
      {},
      make('p', {}, make('strong', {}, model.name ?? t('The model is still being downloaded', 'Das Modell wird noch geholt')), make('span', {}, [where(model), model.everyone ? t('for everybody', 'für alle') : t('for some', 'für einige'), !model.there && t('not available now', 'gerade nicht erreichbar')].filter(Boolean).join(', '))),
    );
  const hasOne = models.some((model) => model.on === 'computer');
  const none = hasBoards(state)
    ? t('Everybody connects their own AI on the page, in Settings, Your AI. Or the server has one for everybody.', 'Alle verbinden ihre eigene KI auf der Seite, in den Einstellungen unter Deine KI. Oder der Server hat eine für alle.')
    : t('The chat has no AI yet. Until then nobody gets an answer there.', 'Der Chat hat noch keine KI. Bis dahin bekommt dort niemand eine Antwort.');
  return [
    make('h1', {}, title),
    state.models && (models.length > 0 ? make('ul', { class: 'rows' }, models.map(row)) : make('p', { class: 'lead' }, none)),
    app.bringsAi &&
      make(
        'section',
        {},
        make('h2', {}, t('This computer as the AI', 'Dieser Rechner als KI')),
        make('p', { class: 'hint' }, t('An open model runs on the graphics card of this computer. Everybody can use it without a key.', 'Ein offenes Modell läuft auf der Grafikkarte dieses Rechners. Alle können es ohne Schlüssel benutzen.')),
        make('div', { class: 'row' }, app.button(hasOne ? t('Choose another model', 'Ein anderes Modell wählen') : t('Set up this computer', 'Diesen Rechner einrichten'), 'computer', ['set'], { class: !hasOne && 'first' }), hasOne && app.button(t('Remove the AI', 'KI entfernen'), 'computer', ['remove'])),
      ),
    make('p', { class: 'hint' }, t('To use another computer or a provider for everybody, open the page: ', 'Einen anderen Rechner oder einen Anbieter für alle richtest du auf der Seite ein: '), outside(settingsOnPage(state, 'server-ai'), t('Settings, Server AI', 'Einstellungen, Server AI'))),
    hasBoards(state) && make('p', { class: 'hint' }, t('You enter a key for one person under People.', 'Einen Schlüssel für eine einzelne Person trägst du unter Personen ein.')),
  ];
}

// ---- Backups

function backupsTab(app) {
  const { state } = app.known;
  const { folder, files } = app.backups ?? { folder: '', files: [] };
  return [
    make('h1', {}, t('Backups', 'Sicherungen')),
    make('div', { class: 'row' }, app.button(t('Back up now', 'Jetzt sichern'), 'backup', [], { class: 'first', off: state?.runs === 'stopped' && t('Tilee is stopped.', 'Tilee ist angehalten.') }), files.length > 0 && make('button', { type: 'button', onclick: () => void call('folder') }, t('Open the folder', 'Ordner öffnen'))),
    files.length > 0
      ? make('ul', { class: 'rows' }, files.map((file) => make('li', {}, make('p', {}, make('strong', {}, moment(file.at)), make('span', {}, `${file.name}, ${size(file.size)}`)), app.button(t('Bring back', 'Zurückholen'), 'restore', [file.name]))))
      : make('p', { class: 'hint' }, t('There are no backups yet.', 'Es gibt noch keine Sicherungen.')),
    make(
      'p',
      { class: 'hint' },
      t(`They are in ${folder}. Each one holds everybody’s files and data.`, `Sie liegen in ${folder}. Jede enthält die Dateien und Daten von allen.`),
      ' ',
      state?.copies?.place ? t('Let nobody else read them.', 'Lass sie sonst niemanden lesen.') : t('Let nobody else read them, and copy them to another disk too.', 'Lass sie sonst niemanden lesen, und kopiere sie auch auf eine andere Platte.'),
    ),
    make('p', { class: 'hint' }, t('The server itself keeps the backup from before the last update.', 'Die Sicherung von vor der letzten Aktualisierung liegt auf dem Server selbst.')),
    make('div', { class: 'row' }, app.button(t('Bring one back from the server', 'Eine vom Server zurückholen'), 'restore')),
    state?.copies && copiesElsewhere(app, state.copies),
  ];
}

/** Copies of the backups at a place that somebody chose, which the server's program makes by itself. */
function copiesElsewhere(app, { place, last, failed, kept }) {
  const isSet = place !== '';
  const how = isSet && [last ? t(`last copy on ${moment(last.at)}, ${size(last.bytes)}`, `letzte Kopie am ${moment(last.at)}, ${size(last.bytes)}`) : t('no copy yet', 'noch keine Kopie'), t(`the newest ${kept} are kept`, `die neuesten ${kept} bleiben`)].join('; ');
  return make(
    'section',
    {},
    make('h2', {}, t('Copies in another place', 'Kopien an einem anderen Ort')),
    isSet
      ? make('ul', { class: 'rows' }, make('li', {}, make('p', {}, make('strong', {}, place), make('span', {}, how), failed && make('span', { class: 'bad' }, t(` It failed on ${moment(failed.at)}: ${failed.why}`, ` Am ${moment(failed.at)} ist es gescheitert: ${failed.why}`)))))
      : make('p', { class: 'hint' }, t('If this computer breaks, its backups are gone too. An encrypted copy can go to another place every night.', 'Geht dieser Rechner kaputt, sind auch seine Sicherungen weg. Jede Nacht kann eine verschlüsselte Kopie an einen anderen Ort gehen.')),
    make('div', { class: 'row' }, isSet && app.button(t('Copy now', 'Jetzt kopieren'), 'copies', ['now']), app.button(isSet ? t('Change', 'Ändern') : t('Choose a place', 'Einen Ort wählen'), 'copies')),
  );
}

// ---- What the programs write

const LOGS = {
  'server.log': () => t('Setup and updates', 'Einrichten und Aktualisieren'),
  'board-hub': () => t('Server', 'Server'),
  'board-provisioner': () => t('Workspaces', 'Arbeitsbereiche'),
  'board-tailscale': () => t('Tunnel (Tailscale)', 'Tunnel (Tailscale)'),
  'board-caddy': () => t('Certificates (Caddy)', 'Zertifikate (Caddy)'),
};
const logName = (of) => LOGS[of]?.() ?? (of.startsWith('board-ws-') ? t(`Workspace of ${of.slice(9)}`, `Arbeitsbereich von ${of.slice(9)}`) : of);

/** A line's own time, level and words; Docker's time stands before those of a container. */
export function read(line, isContainers) {
  let [, at = null, rest] = isContainers ? (/^(\S+) ?(.*)$/s.exec(line) ?? [null, null, line]) : [null, null, line];
  const own = /^(?:== )?(\d{4}-\d\d-\d\dT[\d:.]+Z):? (.*)$/s.exec(rest);
  if (own) [, at, rest] = own;
  let level = /^(debug|info|warn|error)\b/i.exec(rest)?.[1].toLowerCase() ?? null;
  if (level) rest = rest.slice(level.length).trimStart();
  if (rest.startsWith('{')) {
    try {
      // Caddy's lines.
      const { level: its, logger, msg, error } = JSON.parse(rest);
      if (its && msg) [level, rest] = [its, [logger && `${logger}:`, msg, error].filter(Boolean).join(' ')];
    } catch {}
  }
  if (!level && /\b(error|fatal|panic|failed|cannot)\b/i.test(rest)) level = 'warn';
  return { at, level, text: rest, isStep: Boolean(own) && !isContainers };
}

/** The tab with the logs stays as it is while lines come, so that it is drawn once. */
export class Logs {
  #app;
  #of = null;
  #run = 0;
  #seen = 0;
  #lines = [];
  #shown = make('div', { class: 'lines', tabindex: '0', role: 'log', 'aria-label': t('Lines', 'Zeilen') });
  #choice;
  #problems;
  #reads = 0;

  constructor(app) {
    this.#app = app;
    this.#choice = make('select', { 'aria-label': t('Which log', 'Welches Protokoll') });
    this.#choice.addEventListener('change', () => this.#opens(this.#choice.value));
    this.#problems = make('input', { type: 'checkbox', role: 'switch' });
    this.#problems.addEventListener('change', () => this.#draws());
    this.element = make(
      'div',
      { class: 'logs' },
      make('h1', {}, t('Logs', 'Protokolle')),
      make('div', { class: 'row' }, this.#choice, make('label', { class: 'switch' }, this.#problems, t('Only problems', 'Nur Probleme')), copies(() => this.#lines.map(({ line }) => line).join('\n'))),
      this.#shown,
    );
    this.updates();
  }

  /** The containers can be others than before. */
  updates() {
    const logs = this.#app.known.state?.logs?.length > 0 ? this.#app.known.state.logs : ['server.log'];
    const names = JSON.stringify(logs);
    if (this.#choice.dataset.names === names) return;
    this.#choice.dataset.names = names;
    const of = logs.includes(this.#of) ? this.#of : (logs.find((log) => log === 'board-hub') ?? logs[0]);
    this.#choice.replaceChildren(...logs.map((log) => make('option', { value: log, selected: log === of }, logName(log))));
    if (of !== this.#of) this.#opens(of);
  }

  #opens(of) {
    this.#of = of;
    this.#run = 0;
    this.#seen = 0;
    this.#lines = [];
    this.#draws();
    this.goesOn();
  }

  /** Reads for as long as the tab is shown. */
  goesOn() {
    const reads = (this.#reads += 1);
    void listen(
      'logs',
      () => ({ of: this.#of, run: this.#run, seen: this.#seen }),
      async (answer) => {
        if (reads !== this.#reads || answer.status !== 200) return false;
        const { run, seen, lines } = await answer.json();
        if (reads !== this.#reads) return false;
        if (run !== this.#run) this.#lines = [];
        const isAnew = run !== this.#run;
        [this.#run, this.#seen] = [run, seen];
        const isContainers = this.#of !== 'server.log';
        const read_ = lines.map((line) => ({ line, ...read(line, isContainers) }));
        this.#lines = [...this.#lines, ...read_].slice(-3000);
        if (isAnew) this.#draws();
        else this.#adds(read_);
        // Another tab is read in its place.
        if (run === 0) await new Promise((next) => setTimeout(next, 1000));
        return true;
      },
    );
  }
  rests() {
    this.#reads += 1;
  }

  #draws() {
    this.#shown.replaceChildren();
    delete this.#shown.dataset.day;
    this.#adds(this.#lines, true);
  }
  #adds(lines, toEnd = false) {
    const follows = toEnd || this.#shown.scrollTop + this.#shown.clientHeight > this.#shown.scrollHeight - 40;
    const wanted = lines.filter(({ level }) => !this.#problems.checked || level === 'warn' || level === 'error');
    this.#shown.querySelector('.hint')?.remove();
    const time = new Intl.DateTimeFormat(language.name, { timeStyle: 'medium', hourCycle: 'h23' });
    for (const { at, level, text, isStep } of wanted) {
      const on = at && day(at);
      if (on && on !== this.#shown.dataset.day) this.#shown.append(make('div', { class: 'line on' }, on));
      if (on) this.#shown.dataset.day = on;
      this.#shown.append(make('div', { class: `line ${level ?? ''}${isStep ? ' says-step' : ''}` }, at && make('time', { datetime: at }, time.format(new Date(at))), make('span', {}, text)));
    }
    while (this.#shown.childElementCount > 3000) this.#shown.firstElementChild.remove();
    if (this.#shown.childElementCount === 0) this.#shown.append(make('p', { class: 'hint' }, this.#problems.checked ? t('No problems so far.', 'Bisher keine Probleme.') : t('Nothing yet.', 'Noch nichts.')));
    if (follows) this.#shown.scrollTop = this.#shown.scrollHeight;
  }
}

// ---- Its settings

const SWITCHES = [
  ['PASSKEYS', () => 'Passkeys', () => t('People can sign in with a fingerprint or their face.', 'Man kann sich mit Fingerabdruck oder Gesicht anmelden.')],
  ['MCP', () => t('AI apps', 'KI-Apps'), () => t('Claude, ChatGPT and other apps can use a person’s board if that person allows it.', 'Claude, ChatGPT und andere Apps können ein Board benutzen, wenn die Person es erlaubt.')],
  ['MAILBOXES', () => t('Mailboxes', 'Postfächer'), () => t('People can let their assistant read their mail. The password for it is stored in their workspace on this computer.', 'Man kann den Assistenten die eigenen Mails lesen lassen. Das Passwort dafür wird im Arbeitsbereich auf diesem Rechner gespeichert.')],
  ['PAGES', () => t('Public pages', 'Öffentliche Seiten'), () => t('Everybody can make a page that anyone on the internet can open.', 'Alle können eine eigene Seite machen, die jeder im Internet öffnen kann.')],
  ['SERVERS', () => t('Other servers', 'Andere Server'), () => t('Tiles can be shared with people on another Tilee.', 'Tiles lassen sich mit Leuten auf einem anderen Tilee teilen.')],
];
/** Those of a Tilee that is the plain chat alone. */
const ON_THE_CHAT = ['PASSKEYS'];
const megabytes = (budget) => {
  const [, count, unit] = /^(\d+)([mg])/i.exec(budget ?? '12g') ?? [null, '12', 'g'];
  return Number(count) * (unit.toLowerCase() === 'g' ? 1024 : 1);
};

function settings(app) {
  const { state } = app.known;
  const field = (id, name, hint, control) => make('div', { class: 'field' }, make('label', { for: id }, name), control, hint && make('p', { class: 'hint', id: `${id}-hint` }, hint));
  const input = (id, more) => make('input', { id, 'aria-describedby': `${id}-hint`, autocomplete: 'off', ...more });
  const total = state.memory.size / 1024;
  const withBoards = hasBoards(state);
  const switches = withBoards ? SWITCHES : SWITCHES.filter(([name]) => ON_THE_CHAT.includes(name));
  const before = {
    APP_NAME: state.settings.APP_NAME ?? '',
    ADMINS: admins(state).join(','),
    MAX_WORKSPACES: state.settings.MAX_WORKSPACES ?? '8',
    PROVISION_MEMORY_BUDGET: (megabytes(state.settings.PROVISION_MEMORY_BUDGET) / 1024).toFixed(1),
    ...Object.fromEntries(switches.map(([name]) => [name, /^(on|true|1|yes)$/i.test(state.settings[name] ?? '') ? 'on' : 'off'])),
  };
  const shown = [...people(state), ...admins(state).filter((handle) => !people(state).some((one) => one.handle === handle)).map((handle) => ({ handle }))];
  const whyNot = (name) =>
    state.way === 'home-encrypted' && name !== 'PASSKEYS'
      ? t('This only works if your Tilee can be opened from everywhere. You change that under Set up.', 'Das geht nur, wenn man dein Tilee von überall öffnen kann. Das änderst du unter Einrichten.')
      : t('This only works if your Tilee has a name and is encrypted. You change that under Set up.', 'Das geht nur, wenn dein Tilee einen Namen hat und verschlüsselt ist. Das änderst du unter Einrichten.');
  const switched = ([name, title, about]) => {
    const cannot = state.cannot.includes(name);
    return make(
      'label',
      { class: `switch wide${cannot ? ' off' : ''}` },
      make('span', {}, make('strong', {}, title()), make('span', {}, cannot ? whyNot(name) : about())),
      make('input', { type: 'checkbox', role: 'switch', name, checked: before[name] === 'on', disabled: cannot }),
    );
  };
  const now = () => ({
    APP_NAME: form.elements.APP_NAME.value.trim(),
    ADMINS: [...form.querySelectorAll('[name="ADMINS"]:checked')].map((one) => one.value).join(','),
    ...(withBoards && { MAX_WORKSPACES: form.elements.MAX_WORKSPACES.value, PROVISION_MEMORY_BUDGET: form.elements.PROVISION_MEMORY_BUDGET.value }),
    ...Object.fromEntries(switches.map(([name]) => [name, form.elements[name].checked ? 'on' : 'off'])),
  });
  const changed = () => Object.entries(now()).filter(([name, value]) => value !== before[name] && !state.cannot.includes(name));
  const save = make('button', { type: 'submit', class: 'first', disabled: true }, t('Save', 'Speichern'));
  const form = make(
    'form',
    { class: 'settings', novalidate: false },
    field('app-name', t('Name', 'Name'), t('On the pages, and under the icon on a phone.', 'Auf den Seiten und unter dem Symbol auf dem Handy.'), input('app-name', { name: 'APP_NAME', value: before.APP_NAME, placeholder: 'Tilee', maxlength: '40', pattern: '[^"\\\\$`#]*' })),
    make(
      'fieldset',
      { class: 'field' },
      make('legend', {}, t('Admins', 'Admins')),
      shown.map((one) => make('label', { class: 'tick' }, make('input', { type: 'checkbox', name: 'ADMINS', value: one.handle, checked: admins(state).includes(one.handle) }), called(one))),
      make('p', { class: 'hint' }, t('Admins invite people and see all accounts on the page.', 'Admins laden Leute ein und sehen auf der Seite alle Konten.')),
    ),
    withBoards && field('places', t('Places', 'Plätze'), t('This many people can have a workspace here.', 'So viele Leute können hier einen Arbeitsbereich haben.'), input('places', { name: 'MAX_WORKSPACES', type: 'number', min: '1', max: '999', step: '1', required: true, value: before.MAX_WORKSPACES })),
    withBoards && field(
      'memory',
      t('Memory for workspaces, in GB', 'Speicher für Arbeitsbereiche, in GB'),
      t(`Each active workspace uses up to 1.5 GB. This computer has ${gigabytes(total)} for Docker.`, `Jeder aktive Arbeitsbereich braucht bis zu 1,5 GB. Dieser Rechner hat ${gigabytes(total)} für Docker.`),
      input('memory', { name: 'PROVISION_MEMORY_BUDGET', type: 'number', min: '1.5', max: String(Math.max(1.5, Math.floor(total * 10) / 10, Number(before.PROVISION_MEMORY_BUDGET))), step: '0.1', required: true, value: before.PROVISION_MEMORY_BUDGET }),
    ),
    make('div', { class: 'switches' }, switches.map(switched)),
    make('div', { class: 'row save' }, save, make('p', { class: 'hint' }, t('Tilee restarts when you save. That takes a few seconds.', 'Beim Speichern startet Tilee neu. Das dauert einige Sekunden.'))),
  );
  form.addEventListener('input', () => {
    save.disabled = app.isBusy || changed().length === 0 || now().ADMINS === '';
    app.isTyping = changed().length > 0;
  });
  form.addEventListener('submit', (submitted) => {
    submitted.preventDefault();
    const gigabytesOf = (value) => `${Math.max(1536, Math.min(Math.round(Number(value) * 1024), state.memory.size))}m`;
    app.isTyping = false;
    void app.begin('set', changed().map(([name, value]) => `${name}=${name === 'PROVISION_MEMORY_BUDGET' ? gigabytesOf(value) : value}`));
  });
  const newest = state.newest || state.version;
  const isOld = app.program !== '0.0.0' && newest && isLater(newest, app.program);
  return [
    make('h1', {}, t('Settings', 'Einstellungen')),
    form,
    make(
      'section',
      {},
      make('h2', {}, t('This program', 'Dieses Programm')),
      make('p', { class: 'hint' }, `Tilee Server ${app.program}. `, isOld && t(`Version ${newest} is available: `, `Version ${newest} ist verfügbar: `), isOld && outside('https://tilee.app/selfhost', t('Download', 'Herunterladen'))),
    ),
    app.canLeaveDesktop &&
      make(
        'section',
        {},
        make('h2', {}, 'Docker Desktop'),
        make('p', { class: 'hint' }, t('Your Tilee runs in Docker Desktop, and only while somebody is signed in to this computer. It can move into its own small Linux. That starts with this computer and has no window.', 'Dein Tilee läuft in Docker Desktop, und nur, solange jemand an diesem Rechner angemeldet ist. Es kann in ein kleines eigenes Linux umziehen. Das startet mit diesem Rechner und hat kein Fenster.')),
        make('div', { class: 'row' }, app.button(t('Move out of Docker Desktop', 'Aus Docker Desktop umziehen'), 'move')),
      ),
    app.hasOwnLinux &&
      make(
        'section',
        {},
        make('h2', {}, t('Linux and Docker', 'Linux und Docker')),
        make('p', { class: 'hint' }, t('Your Tilee runs in a small Linux on this computer, with Docker in it. Both are brought up to date whenever they start. Here you can replace them with new ones, for example when something in there is broken. Everybody’s accounts, boards and files stay.', 'Dein Tilee läuft in einem kleinen Linux auf diesem Rechner, mit Docker darin. Beide werden bei jedem Start aktualisiert. Hier kannst du sie durch neue ersetzen, zum Beispiel wenn darin etwas kaputt ist. Konten, Boards und Dateien von allen bleiben.')),
        make('div', { class: 'row' }, app.button(t('Renew the Linux', 'Linux erneuern'), 'renew')),
      ),
    make(
      'section',
      {},
      make('h2', {}, t('Remove Tilee', 'Tilee entfernen')),
      make('p', { class: 'hint' }, t('This deletes the server and everybody’s data from this computer. You are asked first and can make a backup.', 'Das löscht den Server und die Daten von allen von diesem Rechner. Du wirst vorher gefragt und kannst eine Sicherung machen.')),
      make('div', { class: 'row' }, app.button(t('Remove Tilee completely', 'Tilee ganz entfernen'), 'remove', [], { class: 'danger' })),
    ),
  ];
}

/** Each tab's name, what it draws, and which of the facts it needs: it is drawn anew when one of those is another. */
export const PANELS = {
  overview: { name: () => t('Overview', 'Übersicht'), draw: (app) => (app.known.cannotSay ? menu(app) : overview(app)), of: (app) => [app.known, app.backups, app.dockerStarts, app.desktop, app.canLeaveDesktop, app.hasLeftOne, app.newAddress] },
  people: { name: () => t('People', 'Personen'), draw: peopleTab, of: ({ known: { state } }) => [state.people, state.workspaces, state.settings.ADMINS, state.runs, state.url] },
  ai: { name: () => t('AI', 'KI'), draw: ai, of: ({ known: { state } }) => [state.models, state.runs, state.url] },
  backups: { name: () => t('Backups', 'Sicherungen'), draw: backupsTab, of: (app) => [app.backups, app.known.state?.runs, app.known.state?.copies] },
  logs: { name: () => t('Logs', 'Protokolle') },
  settings: { name: () => t('Settings', 'Einstellungen'), draw: settings, of: ({ canLeaveDesktop, hasOwnLinux, known: { state } }) => [canLeaveDesktop, hasOwnLinux, state.settings, state.cannot, (state.people ?? []).map((one) => [one.handle, one.name]), state.memory.size, state.newest, state.version] },
};
