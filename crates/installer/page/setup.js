// The first tab: what is done once to set Tilee up, one stage below the other, and later the same with what was chosen.

import { make, outside, t } from './kit.js';

const TITLES = {
  docker: () => 'Docker',
  what: () => t('Chat or boards', 'Chat oder Boards'),
  way: () => t('How people open it', 'Wie alle es öffnen'),
  person: () => t('Your username', 'Dein Benutzername'),
  ai: () => t('The AI', 'Die KI'),
  tunnel: () => t('Your address at Tailscale', 'Deine Adresse bei Tailscale'),
  start: () => t('Download and start', 'Holen und starten'),
  account: () => t('Your account', 'Dein Konto'),
};

/** Windows: a new one does not use the Docker Desktop that is here (setup.rs, `Wanted`). */
const getsItsOwn = (app) => app.canLeaveDesktop && !app.known.state;

/** What comes, in a line each, for somebody who has not begun. */
const about = (of, app) =>
  ({
    docker: () =>
      app.known.docker === 'nothing' || getsItsOwn(app)
        ? t('The program that Tilee runs in. It is installed for you, and your computer asks for permission.', 'Das Programm, in dem Tilee läuft. Es wird für dich installiert, und dein Rechner fragt dich um Erlaubnis.')
        : t('The program that Tilee runs in.', 'Das Programm, in dem Tilee läuft.'),
    what: () => t('Chat and boards, or just the chat.', 'Chat und Boards, oder nur der Chat.'),
    way: () => t('From everywhere or only at home.', 'Von überall oder nur zu Hause.'),
    person: () => t('You sign in with it.', 'Damit meldest du dich an.'),
    ai: () => t('One on this computer for everybody, or another one.', 'Die eigene dieses Rechners für alle, oder eine andere.'),
    tunnel: () => t('You sign in there and Tilee gets its address.', 'Du meldest dich dort an, und Tilee bekommt seine Adresse.'),
    start: () => t('This runs by itself. It takes a few minutes, and up to 20 more for a new address.', 'Das läuft von selbst. Es dauert ein paar Minuten, und bis zu 20 mehr für eine neue Adresse.'),
    account: () => t('You open a link and choose a password.', 'Du öffnest einen Link und wählst ein Passwort.'),
  })[of]();

/** What is worth knowing about a stage while somebody is in it: a heading, and pairs of a name and its words. */
const EXPLAINED = {
  docker: () => [
    t('What Docker does', 'Was Docker macht'),
    [t('The program', 'Das Programm'), t('Docker runs programs separately from the rest of a computer. Tilee and everything people keep in it are inside Docker.', 'Docker führt Programme getrennt vom Rest eines Rechners aus. Tilee liegt ganz darin, mit allem, was ihr dort ablegt.')],
    [t('The permission', 'Die Erlaubnis'), t('Only an administrator of this computer may install programs. That is why it asks you first.', 'Programme installieren darf nur, wer diesen Rechner verwaltet. Deshalb fragt er dich vorher.')],
    [t('If it takes long', 'Wenn es lange dauert'), t('The first start of Docker takes several minutes. Some computers have to restart once. Tilee Server then goes on at the same place.', 'Der erste Start von Docker braucht mehrere Minuten. Manche Rechner müssen einmal neu starten. Danach macht Tilee Server an derselben Stelle weiter.')],
  ],
  what: () => [
    t('Boards or only the chat', 'Boards oder nur der Chat'),
    [t('Boards', 'Boards'), t('Everyone gets a page of their own with tiles, for example a shopping list, a calendar or a small game. People describe what they want, and the AI builds it.', 'Alle bekommen eine eigene Seite mit Tiles, etwa Einkaufsliste, Kalender oder ein kleines Spiel. Man beschreibt, was man haben möchte, und die KI baut es.')],
    [t('Only the chat', 'Nur der Chat'), t('One simple page where people write with an AI. It also runs well on a small computer.', 'Eine einfache Seite, auf der man mit einer KI schreibt. Sie läuft auch auf einem kleinen Rechner gut.')],
    [t('Memory', 'Arbeitsspeicher'), t('What counts is how many people use their board at the same time. A board that nobody uses goes to sleep and needs no memory.', 'Es zählt, wie viele ihr Board gleichzeitig benutzen. Ein Board, das gerade niemand benutzt, schläft und braucht keinen Speicher.')],
    [t('Changing it later', 'Später ändern'), t('You can add boards at any time. You can’t remove them again, because people have tiles and files there.', 'Boards kannst du jederzeit dazunehmen. Entfernen lassen sie sich nicht mehr, weil dort Tiles und Dateien liegen.')],
  ],
  way: () => [
    t('Which way is right for you', 'Welcher Weg zu dir passt'),
    ['Tailscale', t('A company that connects this computer to the internet through a tunnel. Choose this if you are unsure. It works with every connection, and your router stays as it is.', 'Eine Firma, die diesen Rechner durch einen Tunnel mit dem Internet verbindet. Nimm das, wenn du unsicher bist. Es geht mit jedem Anschluss, und dein Router bleibt, wie er ist.')],
    [t('Your own router', 'Dein eigener Router'), t('People come straight to your internet connection. You need the password of your router and a name for your connection. With some cable and fibre connections this is impossible.', 'Alle kommen direkt über deinen Internetanschluss. Du brauchst das Passwort deines Routers und einen Namen für den Anschluss. An manchen Kabel- und Glasfaseranschlüssen geht es nicht.')],
    [t('Only at home', 'Nur zu Hause'), t('Nobody can open Tilee outside your home. At home it also works while your internet is down.', 'Unterwegs kann niemand Tilee öffnen. Zu Hause geht es auch, wenn das Internet ausfällt.')],
    [t('Encrypted at home', 'Zu Hause verschlüsselt'), t('Tilee makes a certificate for this computer alone. Every phone and computer that opens Tilee has to get it once, which takes about two minutes. Without encryption nobody needs it, but others in your Wi-Fi could read along.', 'Tilee macht ein Zertifikat, das nur für diesen Rechner gilt. Jedes Handy und jeder Rechner, der Tilee öffnet, muss es einmal bekommen. Das dauert etwa zwei Minuten. Ohne Verschlüsselung braucht es niemand, aber andere in deinem WLAN könnten mitlesen.')],
    [t('A rented server', 'Ein gemieteter Server'), t('It already has an address on the internet. A name such as tilee.example.org is easier to remember, and some features need one.', 'Er hat schon eine Adresse im Internet. Einen Namen wie tilee.example.org merkt man sich leichter, und einige Funktionen brauchen ihn.')],
    [t('Changing it later', 'Später ändern'), t('You can choose another way here at any time. Tilee then gets a new address, and everyone signs in once more.', 'Du kannst hier jederzeit einen anderen Weg wählen. Tilee bekommt dann eine neue Adresse, und alle melden sich einmal neu an.')],
  ],
  person: () => [
    t('What the username is for', 'Wofür der Benutzername ist'),
    [t('Signing in', 'Anmelden'), t('You sign in with it, together with your password. You choose the password at the end.', 'Du meldest dich damit und mit deinem Passwort an. Das Passwort wählst du am Ende.')],
    [t('Sharing', 'Teilen'), t('Others on your Tilee find you by it when they share a tile with you.', 'Andere auf deinem Tilee finden dich darüber, wenn sie ein Tile mit dir teilen.')],
    [t('You are the admin', 'Du bist Admin'), t('You invite people and change the settings. Later you can make others admins too.', 'Du lädst Leute ein und änderst die Einstellungen. Später kannst du auch andere zu Admins machen.')],
  ],
  ai: () => [
    t('Which AI to choose', 'Welche KI du wählst'),
    [t('This computer’s own', 'Die eigene dieses Rechners'), t('An open model runs on the graphics card of this computer. What people write never leaves it. It knows less than the AI of a large provider, and answers only while this computer is on.', 'Ein offenes Modell läuft auf der Grafikkarte dieses Rechners. Was ihr schreibt, bleibt hier. Es weiß weniger als die KI eines großen Anbieters und antwortet nur, solange dieser Rechner läuft.')],
    [t('The AI of a provider', 'Die KI eines Anbieters'), t('It knows more and answers faster on most computers. It needs a subscription or a key, and the provider receives what people write.', 'Sie weiß mehr und antwortet meist schneller. Sie braucht ein Abo oder einen Schlüssel, und der Anbieter bekommt, was ihr schreibt.')],
    [t('The download', 'Der Download'), t('A model is several gigabytes large. It is fetched once, while you already go on here.', 'Ein Modell ist mehrere Gigabyte groß. Es wird einmal geholt, und du machst hier schon weiter.')],
    [t('Changing it later', 'Später ändern'), t('You can add another AI or remove this one at any time.', 'Du kannst jederzeit eine andere KI dazunehmen oder diese entfernen.')],
  ],
  tunnel: () => [
    t('About Tailscale', 'Über Tailscale'),
    [t('What it does', 'Was es macht'), t('Tailscale gives your Tilee a fixed address. Whoever opens it is led through the tunnel to this computer.', 'Tailscale gibt deinem Tilee eine feste Adresse. Wer sie öffnet, wird durch den Tunnel zu diesem Rechner geführt.')],
    [t('What it can see', 'Was es sehen kann'), t('Tailscale can see when your address is opened and from which connection. It can’t see what is on the page or what people write.', 'Tailscale kann sehen, wann deine Adresse geöffnet wird und von welchem Anschluss. Was auf der Seite steht und was ihr schreibt, sieht es nicht.')],
    [t('What it costs', 'Was es kostet'), t('The free plan is enough.', 'Der kostenlose Tarif reicht.')],
    [t('Ending it', 'Aufhören'), t('Choose another way here, or remove this computer in your Tailscale account. The address then leads nowhere.', 'Wähle hier einen anderen Weg, oder entferne diesen Rechner in deinem Konto bei Tailscale. Die Adresse führt dann ins Leere.')],
  ],
  start: () => [
    t('What happens now', 'Was jetzt passiert'),
    [t('Downloading', 'Herunterladen'), t('Tilee’s programs are fetched from GitHub. Each one is signed, and the signature is checked before anything starts.', 'Die Programme von Tilee kommen von GitHub. Jedes trägt eine Signatur, und die wird geprüft, bevor etwas startet.')],
    [t('How long it takes', 'Wie lange es dauert'), t('A few minutes, depending on your internet connection. A new address at Tailscale takes up to 20 minutes more.', 'Ein paar Minuten, je nach Internetanschluss. Eine neue Adresse bei Tailscale braucht bis zu 20 Minuten mehr.')],
    [t('Where your data is', 'Wo eure Daten liegen'), t('Everything stays on this computer. Once Tilee runs, you can make backups here.', 'Alles bleibt auf diesem Rechner. Sobald Tilee läuft, kannst du hier Sicherungen machen.')],
    [t('If it fails', 'Wenn es nicht klappt'), t('You can simply try again. What is already there is not fetched twice.', 'Du kannst es einfach noch einmal versuchen. Was schon da ist, wird nicht noch einmal geholt.')],
  ],
  account: () => [
    t('Your account', 'Dein Konto'),
    [t('The link', 'Der Link'), t('It is for you alone. Whoever has it can make your account, so don’t pass it on.', 'Er ist nur für dich. Wer ihn hat, kann dein Konto anlegen, gib ihn also nicht weiter.')],
    [t('The password', 'Das Passwort'), t('Keep it in a password manager. If you forget it, Tilee Server makes you a link for a new one.', 'Bewahre es in einem Passwortmanager auf. Vergisst du es, macht dir Tilee Server einen Link für ein neues.')],
    [t('The others', 'Die anderen'), t('Everyone you invite gets a link of their own and chooses a username and a password.', 'Wen du einlädst, bekommt einen eigenen Link und wählt Benutzername und Passwort selbst.')],
    [t('This computer', 'Dieser Rechner'), t('People reach Tilee only while it is on. Switch off its sleep mode in the system’s settings.', 'Tilee ist nur erreichbar, solange er läuft. Schalte den Ruhezustand in den Einstellungen des Systems aus.')],
  ],
};
/** The tile with that, beside the stage. */
function explains(of) {
  const [title, ...about] = EXPLAINED[of]();
  return make('aside', { class: 'explains', 'aria-label': title }, make('h3', {}, title), make('dl', {}, about.map(([name, words]) => make('div', {}, make('dt', {}, name), make('dd', {}, words)))));
}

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
    stage.querySelector('.explains')?.remove();
    if (stage.dataset.stage === 'docker') stage.querySelector('.about').textContent = t('Docker is running.', 'Docker läuft.');
    // No question was asked where this computer cannot be the AI.
    if (stage.dataset.stage === 'ai' && !stage.dataset.answered) stage.querySelector('.about').textContent = t('You choose it later on the page.', 'Du wählst sie später auf der Seite.');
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
    if (this.#now !== stage) {
      talk.replaceChildren();
      talk.after(explains(of));
    }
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
        ? t('The setup was interrupted. Answer the questions once more.', 'Das Einrichten wurde unterbrochen. Beantworte die Fragen noch einmal.')
        : t(
            'Here you set up your own Tilee on this computer. Your family opens it in the browser, on the phone too. Everything they put there stays on this computer, so it has to stay on.',
            'Hier richtest du dein eigenes Tilee auf diesem Rechner ein. Deine Familie öffnet es im Browser, auch auf dem Handy. Alles, was ihr dort ablegt, bleibt auf diesem Rechner. Er muss dafür eingeschaltet bleiben.',
          ),
    ),
    new Stages(app).element,
    make('div', { class: 'row' }, app.button(t('Go on', 'Weiter'), '', [], { class: 'first' }), make('p', { class: 'hint' }, t('About half an hour. Most of it runs by itself.', 'Etwa eine halbe Stunde. Das meiste läuft von selbst.'))),
  ];
}

export const WAYS = {
  tailscale: () => t('From everywhere, through Tailscale', 'Von überall, durch Tailscale'),
  name: () => t('From everywhere, with your own name', 'Von überall, mit einem eigenen Namen'),
  address: () => t('From everywhere, at the server’s address', 'Von überall, über die Adresse des Servers'),
  home: (url) => (url.startsWith('http://localhost:') ? t('Only on this computer', 'Nur auf diesem Rechner') : t('Only in your home network', 'Nur in deinem Heimnetz')),
  'home-encrypted': () => t('Only in your home network, encrypted', 'Nur in deinem Heimnetz, verschlüsselt'),
};

/** Whether this Tilee has boards, or is the plain chat alone. */
export const hasBoards = (state) => state.settings.BOARDS !== 'off';

/** What was chosen, once it is set up, and the way to choose anew. */
export function chosen(app) {
  const { state } = app.known;
  const ownAi = hasBoards(state) ? t('Everybody connects their own.', 'Alle verbinden eine eigene.') : t('None yet. Until then nobody gets an answer in the chat.', 'Noch keine. Bis dahin bekommt im Chat niemand eine Antwort.');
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
      stage('docker', t('Docker is running, and Tilee in it.', 'Docker läuft, und Tilee darin.')),
      hasBoards(state)
        ? stage('what', t('Chat and boards.', 'Chat und Boards.'))
        : stage('what', t('Just the chat. With boards, everybody also gets tiles and an assistant that builds them. Each person who uses Tilee at the same time needs about 1.5 GB of memory.', 'Nur der Chat. Mit Boards bekommen alle auch Tiles und einen Assistenten, der sie baut. Jede Person, die Tilee gleichzeitig benutzt, braucht etwa 1,5 GB Speicher.'), app.button(t('Add boards', 'Boards dazunehmen'), 'set', ['BOARDS=on'])),
      stage('way', [WAYS[state.way]?.(state.url) ?? '', ': ', outside(state.url, state.url)], app.button(t('Change', 'Ändern'), 'setup')),
      stage('ai', models.length > 0 ? models.join(', ') : ownAi, make('button', { type: 'button', onclick: () => app.goes('ai') }, missing.includes('ai') ? t('Choose an AI', 'KI wählen') : t('Change', 'Ändern'))),
      stage('account', state.awaits ? t(`${own} has no account yet.`, `${own} hat noch kein Konto.`) : own, state.awaits && app.button(t('Show my link', 'Meinen Link zeigen'), 'own', [], { class: 'first' })),
    ),
  ];
}
