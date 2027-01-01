// The first tab: what is done once to set Tilee up, one stage below the other, and later the same with what was chosen.

import { make, outside, t } from './kit.js';

const TITLES = {
  docker: () => 'Docker',
  what: () => t('What is in it', 'Was dazugehört'),
  way: () => t('How people get to it', 'Wie alle hierher kommen'),
  person: () => t('Your user name', 'Dein Benutzername'),
  ai: () => t('The AI', 'Die KI'),
  tunnel: () => t('Your address at Tailscale', 'Deine Adresse bei Tailscale'),
  start: () => t('Fetch and start', 'Holen und starten'),
  account: () => t('Your own account', 'Dein eigenes Konto'),
};

/** Windows: a new one does not use the Docker Desktop that is here (setup.rs, `Wanted`). */
const getsItsOwn = (app) => app.canLeaveDesktop && !app.known.state;

/** What comes, in a line each, for somebody who has not begun. */
const about = (of, app) =>
  ({
    docker: () =>
      app.known.docker === 'nothing' || getsItsOwn(app)
        ? t('The program that Tilee runs in. It is installed for you, and your computer asks for your leave.', 'Das Programm, in dem Tilee läuft. Es wird für dich installiert, und dein Rechner fragt dich um Erlaubnis.')
        : t('The program that Tilee runs in.', 'Das Programm, in dem Tilee läuft.'),
    what: () => t('Chat and boards, or just the chat.', 'Chat und Boards, oder nur der Chat.'),
    way: () => t('From everywhere, with a free account at Tailscale, or only at home.', 'Von überall, mit einem kostenlosen Konto bei Tailscale, oder nur zu Hause.'),
    person: () => t('What you are called there.', 'Wie du dort heißt.'),
    ai: () => t('This computer’s own for everybody, or another one.', 'Die eigene dieses Rechners für alle, oder eine andere.'),
    tunnel: () => t('You sign in there, and Tilee gets its address.', 'Du meldest dich dort an, und Tilee bekommt seine Adresse.'),
    start: () => t('Goes by itself: some minutes, and up to 20 more for a new address.', 'Geht von selbst: ein paar Minuten, und bis zu 20 mehr für eine neue Adresse.'),
    account: () => t('You open a link and choose a password.', 'Du öffnest einen Link und wählst ein Passwort.'),
  })[of]();

/** The stages of a first setting up, and where in them its conversation is. */
export class Stages {
  element = make('ol', { class: 'stages' });
  #app;
  #now = null;

  constructor(app) {
    this.#app = app;
    for (const of of ['docker', 'what', 'way', 'person', ...(app.bringsAi ? ['ai'] : []), 'start', 'account']) this.element.append(this.#stage(of));
    if (app.known.docker === 'ready' && !getsItsOwn(app)) this.#leaves(this.#at('docker'));
  }

  #stage(of) {
    const talk = make('div', { class: 'talk', id: `talk-${of}` });
    const more = make('button', { type: 'button', class: 'quiet more', 'aria-expanded': 'false', 'aria-controls': talk.id, hidden: true, onclick: () => {
      const isOpen = more.getAttribute('aria-expanded') === 'true';
      more.setAttribute('aria-expanded', String(!isOpen));
    } }, t('Details', 'Details'));
    return make('li', { class: 'stage next', 'data-stage': of }, make('span', { class: 'mark' }), make('h2', {}, TITLES[of]()), more, make('p', { class: 'about' }, about(of, this.#app)), talk);
  }
  #at(of) {
    return this.element.querySelector(`[data-stage="${of}"]`);
  }
  #leaves(stage) {
    stage.className = 'stage past';
    if (stage.dataset.stage === 'docker') stage.querySelector('.about').textContent = t('Is here, and runs.', 'Ist da und läuft.');
    // No question was asked where this computer cannot be the AI.
    if (stage.dataset.stage === 'ai' && !stage.dataset.answered) stage.querySelector('.about').textContent = t('Is chosen later, on the page.', 'Wird später gewählt, auf der Seite.');
    if (stage.dataset.stage === 'start') stage.querySelector('.about').textContent = t('Done.', 'Fertig.');
    stage.querySelector('.more').hidden = stage.querySelector('.talk').childElementCount === 0;
    stage.querySelector('.more').setAttribute('aria-expanded', 'false');
  }

  /** The stage that begins; the place for what is said in it. */
  enters(of) {
    if (!TITLES[of]) return this.#now?.querySelector('.talk') ?? this.enters('docker');
    // Tailscale only has a part in it for whoever chose that way.
    if (!this.#at(of)) this.#at('start').before(this.#stage(of));
    const stage = this.#at(of);
    // Those before it are done, and those behind it come once more after a "no".
    let isBefore = true;
    for (const one of this.element.children) {
      if (one === stage) isBefore = false;
      else if (isBefore) this.#leaves(one);
      else if (one.classList.contains('past')) one.replaceWith(this.#stage(one.dataset.stage));
    }
    stage.className = 'stage now';
    stage.querySelector('.more').hidden = true;
    const talk = stage.querySelector('.talk');
    if (this.#now !== stage) talk.replaceChildren();
    this.#now = stage;
    return talk;
  }

  /** What was answered in this stage is what it is about from then on. */
  answered(text) {
    if (!this.#now || !text) return;
    this.#now.dataset.answered = 'yes';
    this.#now.querySelector('.about').textContent = text.replace(/ \((recommended|empfohlen)\)/, '');
  }
}

/** Before it begins. */
export function front(app, wasBrokenOff) {
  return [
    make('h1', {}, t('Set up Tilee', 'Tilee einrichten')),
    make(
      'p',
      { class: 'lead' },
      wasBrokenOff
        ? t('The setting up was broken off. It goes through the questions once more.', 'Das Einrichten wurde abgebrochen. Es geht die Fragen noch einmal durch.')
        : t(
            'Your own Tilee, on this computer: your family uses it in the browser, on the phone too. Everything they put there stays here, so the computer has to stay switched on.',
            'Dein eigenes Tilee, auf diesem Rechner: Deine Familie benutzt es im Browser, auch auf dem Handy. Alles, was ihr dort ablegt, bleibt hier. Dafür muss der Rechner eingeschaltet bleiben.',
          ),
    ),
    new Stages(app).element,
    make('div', { class: 'row' }, app.button(t('Go on', 'Weiter'), '', [], { class: 'first' }), make('p', { class: 'hint' }, t('About half an hour, most of it by itself.', 'Etwa eine halbe Stunde, das meiste davon von selbst.'))),
  ];
}

export const WAYS = {
  tailscale: () => t('From everywhere, through Tailscale', 'Von überall, durch Tailscale'),
  name: () => t('From everywhere, by a name of your own', 'Von überall, über einen eigenen Namen'),
  address: () => t('From everywhere, by the server’s address', 'Von überall, über die Adresse des Servers'),
  home: (url) => (url.startsWith('http://localhost:') ? t('Only on this computer', 'Nur auf diesem Rechner') : t('Only in your home network', 'Nur in deinem Heimnetz')),
};

/** Whether this Tilee has boards, or is the plain chat alone. */
export const hasBoards = (state) => state.settings.BOARDS !== 'off';

/** What was chosen, once it is set up, and the way to choose anew. */
export function chosen(app) {
  const { state } = app.known;
  const ownAi = hasBoards(state) ? t('Everybody connects one of their own.', 'Alle verbinden eine eigene.') : t('None yet, so nobody gets an answer in the chat.', 'Noch keine, also bekommt im Chat niemand eine Antwort.');
  const own = (state.settings.ADMINS ?? '').split(/[, ]+/)[0];
  const models = (state.models ?? []).map((model) => model.name).filter(Boolean);
  // What is still to be done: their account, and in the chat an AI for everybody.
  const missing = [state.awaits && 'account', state.models?.length === 0 && !hasBoards(state) && 'ai'];
  const stage = (of, what, ...actions) => make('li', { class: `stage ${missing.includes(of) ? 'next' : 'past'}` }, make('span', { class: 'mark' }), make('h2', {}, TITLES[of]()), make('p', { class: 'about' }, what), actions.length > 0 && make('div', { class: 'row' }, actions));
  return [
    make('h1', {}, t('Tilee is set up', 'Tilee ist eingerichtet')),
    make(
      'ol',
      { class: 'stages chosen' },
      stage('docker', t('Runs, and Tilee in it.', 'Läuft, und Tilee darin.')),
      hasBoards(state)
        ? stage('what', t('Chat and boards.', 'Chat und Boards.'))
        : stage('what', t('Just the chat. With boards, everybody also gets tiles and an assistant that builds them; each person who is at it needs about 1.5 GB of memory.', 'Nur der Chat. Mit Boards bekommen alle auch Kacheln und einen Assistenten, der sie baut; jede Person, die gerade daran ist, braucht etwa 1,5 GB Speicher.'), app.button(t('Add boards', 'Boards dazunehmen'), 'set', ['BOARDS=on'])),
      stage('way', [WAYS[state.way]?.(state.url) ?? '', ': ', outside(state.url, state.url)], app.button(t('Change', 'Ändern'), 'setup')),
      stage('ai', models.length > 0 ? models.join(', ') : ownAi, make('button', { type: 'button', onclick: () => app.goes('ai') }, missing.includes('ai') ? t('Choose one', 'Eine wählen') : t('Change', 'Ändern'))),
      stage('account', state.awaits ? t(`${own} has no account there yet.`, `${own} hat dort noch kein Konto.`) : own, state.awaits && app.button(t('Show my link', 'Meinen Link zeigen'), 'own', [], { class: 'first' })),
    ),
  ];
}
