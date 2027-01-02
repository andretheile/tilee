// A round of the conversation, as it is said: crates/installer/src/talk.rs has the kinds of events. It is drawn into a
// place that whoever shows it gives, and holds nothing that the program does not have.

import { call, copies, drawn, language, make, outside, pictured, t, withLinks } from './kit.js';

/** An answer's first words are its name: "At home: a small computer". What follows stands below it, as a sentence of its own. */
function named(answer) {
  const [, name, rest] = /^(.+?)[.:]\s+(.+)$/s.exec(answer) ?? [null, answer, ''];
  return rest ? [make('strong', {}, name), make('span', {}, rest[0].toUpperCase() + rest.slice(1))] : [make('strong', {}, name)];
}

// ---- What Tailscale is for: Tilee on this computer; an address, and a tunnel to it; the family with the link.

const HOUSE = '<path class="ink" d="M18 62 70 22l52 40M28 56v52h84V56"/><rect class="ink" x="44" y="58" width="52" height="34" rx="4"/><path class="ink" d="M60 100h20"/><path class="tile" d="M49 63h20v11H49zM73 63h18v24H73zM49 78h20v9H49z"/>';
/** The address, around x = 0. */
const TAG = '<rect class="tag" x="-47" y="0" width="94" height="28" rx="14"/><circle class="tile" cx="-34" cy="14" r="4"/><text x="7" y="18">tilee….ts.net</text>';
const PHONE = '<rect class="ink face" x="-14" width="28" height="46" rx="6"/><path class="tile" d="M-9 7H9v9H-9zM-9 19h8v18h-8zM2 19h7v18H2z"/>';
const LAPTOP = '<rect class="ink face" x="-25" y="8" width="50" height="33" rx="4"/><path class="ink" d="M-32 46h64"/><path class="tile" d="M-19 14h20v9h-20zM5 14h14v21H5zM-19 26h20v9h-20z"/>';
const PICTURES = {
  tailscale: [
    `<g transform="translate(80 8)">${HOUSE}</g>`,
    `<g transform="translate(-6 8)">${HOUSE}</g><path class="tunnel" d="M116 86h72"/><path class="ink dashed" d="M116 86h72"/><rect class="ink face" x="140" y="75" width="24" height="20" rx="4"/><path class="ink" d="M145 75v-5a7 7 0 0 1 14 0v5"/><circle class="ink globe" cx="236" cy="86" r="28"/><path class="ink" d="M208 86h56M236 58c-18 16-18 40 0 56M236 58c18 16 18 40 0 56"/><g transform="translate(236 14)">${TAG}</g>`,
    `<g transform="translate(150 12)">${TAG}</g><path class="ink dashed" d="M120 44c-8 14-52 4-60 24M150 44v24M180 44c8 14 52 4 60 24"/><g transform="translate(60 74)">${PHONE}</g><g transform="translate(150 74)">${LAPTOP}</g><g transform="translate(240 74)">${PHONE}</g>`,
  ],
};

function explained({ of, text, pictures, steps }) {
  return make(
    'section',
    { class: 'card explained' },
    make('h3', {}, text),
    make('ol', { class: 'pictures' }, pictures.map((words, n) => make('li', {}, PICTURES[of]?.[n] && drawn('0 0 300 130', PICTURES[of][n]), make('p', {}, words)))),
    make('h4', {}, t('What you do there', 'Was du dort tust')),
    make('ol', { class: 'steps' }, steps.map((words) => make('li', {}, words))),
  );
}

export function link({ url, picture }) {
  return make(
    'div',
    { class: 'card link' },
    make('div', { class: 'ways' }, make('div', { class: 'address' }, url), make('div', { class: 'row' }, outside(url, t('Open', 'Öffnen'), { class: 'button first' }), copies(url))),
    pictured(picture, t('The same link for the camera of a phone', 'Derselbe Link für die Kamera eines Handys')),
  );
}

/** Large, with what is ready and the time so far, or people take it for a fault. */
function waiting({ text, more, parts }) {
  return make(
    'section',
    { class: 'card wait' },
    make('h3', {}, text),
    make('div', { class: 'bar', role: 'presentation' }, make('span', {})),
    make('p', { class: 'time' }),
    make('ul', {}, parts.map((part) => make('li', { class: part.startsWith('✓') ? 'good' : 'open' }, part.replace(/^✓ /, '')))),
    make('p', { class: 'more' }, withLinks(more)),
  );
}

export class Conversation {
  round = 0;
  running = false;
  task = { does: '', with: [] };
  /** Its events so far. */
  events = [];
  /** The end of it, once it is there. */
  end = null;
  /** The open question: its place, and whether nothing has been asked before it. */
  open = null;
  /** By their places: the questions, to put the answers in their stead. */
  #questions = new Map();
  /** The step that goes on, and since when. */
  #step = null;
  /** What takes so long that it looks broken: its card, and since when it is there. */
  #wait = null;
  /** Where the next event goes; the stages of the setting up have a place each. */
  #place = make('div', {});
  #placed;

  /** `placed` is told of each event that says where the conversation goes on, and gives the place for it. */
  constructor(placed) {
    this.#placed = placed;
  }

  /** Something is set up or changed just now, and the page is where it goes on. */
  get isAtWork() {
    return this.running && !this.open?.isFirst;
  }
  /** What it said last in words, for a line above the tab it was begun in. */
  get lastWords() {
    return this.events.findLast((event) => event.type === 'say' || event.type === 'stop')?.text ?? '';
  }
  get hasLink() {
    return this.events.some((event) => event.type === 'link');
  }

  /** Takes what is new; the last element that came of it, if any did. */
  takes(news) {
    if (news.round !== this.round) {
      Object.assign(this, { round: news.round, events: [], end: null, open: null });
      this.#questions = new Map();
      this.#step = null;
      this.#wait = null;
      this.#place = this.#placed({ type: 'begin' }, this.#place, news);
    }
    this.running = news.running;
    this.task = { does: news.does, with: news.with };
    let last = null;
    for (const event of news.events) {
      this.#place = this.#placed(event, this.#place, news);
      const element = this.#draw(event, this.events.length);
      this.events.push(event);
      if (!element) continue;
      this.#place.append(element);
      last = element;
    }
    return last;
  }

  #draw(event, place) {
    switch (event.type) {
      case 'say': {
        const kind = { '✓': ' good', '✗': ' bad', '!': ' note' }[event.text[0]] ?? '';
        return make('p', { class: `said${kind}` }, withLinks(event.text));
      }
      case 'stop':
        return make('p', { class: 'stop', role: 'alert' }, withLinks(event.text));
      case 'step':
        this.#step = { element: make('div', { class: 'step goes-on' }, make('span', { class: 'mark' }), make('span', {}, event.text), make('span', { class: 'far' })), since: Date.now(), far: '' };
        return this.#step.element;
      case 'progress':
        if (this.#step) this.#step.far = event.text;
        return null;
      case 'done':
      case 'failed': {
        const step = this.#step?.element;
        if (!step) return null;
        step.className = `step ${event.type}`;
        step.querySelector('.far').remove();
        if (event.text) step.append(make('pre', {}, event.text));
        this.#step = null;
        return null;
      }
      case 'output': {
        const before = this.#place.lastElementChild;
        if (before?.matches('details.output')) {
          before.querySelector('pre').append(`\n${event.text}`);
          return null;
        }
        return make('details', { class: 'output', open: true }, make('summary', {}, t('What the programs say', 'Was die Programme sagen')), make('pre', {}, event.text));
      }
      case 'link':
        return link(event);
      case 'explain':
        return explained(event);
      case 'wait': {
        const card = waiting(event);
        // What came before it is done, and this is what counts now.
        for (const done of this.#place.querySelectorAll('.explained, .link')) done.remove();
        this.#wait?.element.replaceWith(card);
        const isNew = !this.#wait;
        this.#wait = { element: card, since: this.#wait?.since ?? Date.now() };
        this.#drawTime();
        return isNew ? card : null;
      }
      case 'waited':
        this.#wait?.element.remove();
        this.#wait = null;
        return null;
      case 'question': {
        const element = this.#question(event, place);
        this.#questions.set(place, { element, event });
        this.open = { place, isFirst: event.back === false };
        return element;
      }
      case 'answer':
        this.open = null;
        this.#answered(event);
        return null;
      case 'end':
        this.open = null;
        this.end = event;
        // Whoever left it stands no longer before a question.
        for (const card of this.#place.querySelectorAll('.question')) card.remove();
        return null;
      default:
        return null;
    }
  }

  /** Leaves the open question: for the start of this round or, with `leaves`, for good. */
  async back(leaves) {
    if (!this.open) return;
    const { place } = this.open;
    this.#rests(place);
    await call('back', { round: this.round, from: place, german: language.german, leaves });
  }
  #rests(place) {
    for (const control of this.#questions.get(place).element.querySelectorAll('button, input')) control.disabled = true;
  }

  #question(event, place) {
    const send = async (text) => {
      this.#rests(place);
      await call('answer', { round: this.round, to: place, text });
    };
    const button = (label, text, first) => make('button', { type: 'button', class: first && 'first', onclick: () => void send(text) }, label);
    const title = make('h3', { id: `question-${place}` }, withLinks(event.text));
    const card = make('div', { class: 'card question', role: 'group', 'aria-labelledby': `question-${place}` }, title);
    if (event.kind === 'choose') {
      card.append(make('div', { class: 'answers' }, event.answers.map((answer, n) => make('button', { type: 'button', onclick: () => void send(String(n + 1)) }, named(answer)))));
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
    const isSettingUp = this.task.does === '';
    if (event.back && isSettingUp) card.append(make('button', { type: 'button', class: 'quiet', onclick: () => void this.back(false) }, t('Back to the start', 'Zurück zum Anfang')));
    else if (event.back !== undefined && !isSettingUp) card.append(make('button', { type: 'button', class: 'quiet', onclick: () => void this.back(true) }, t('Cancel', 'Abbrechen')));
    return card;
  }

  /** The question makes room for one line that says what was answered. */
  #answered({ to, text }) {
    const asked = this.#questions.get(to);
    if (!asked) return;
    if (asked.event.kind === 'next') return asked.element.remove();
    asked.element.replaceWith(make('p', { class: 'answered' }, `${asked.event.text} `, make('strong', {}, this.said(to, text))));
  }
  /** What was said to the question at this place, in words. */
  said(to, text) {
    const { kind, answers } = this.events[to];
    if (kind === 'choose') return /^(.+?)([.:]\s|$)/s.exec(answers[Number(text) - 1] ?? '')?.[1] ?? '';
    if (kind === 'yes') return text === 'n' ? t('No', 'Nein') : t('Yes', 'Ja');
    return kind === 'secret' ? '••••••••' : text;
  }

  /** The time that goes by, once a second. */
  ticks() {
    this.#drawTime();
    if (!this.#step) return;
    const seconds = Math.round((Date.now() - this.#step.since) / 1000);
    const time = seconds < 60 ? '' : t(`${Math.floor(seconds / 60)} min`, `${Math.floor(seconds / 60)} Min.`);
    this.#step.element.querySelector('.far').replaceChildren(...[this.#step.far, time].filter(Boolean).map((fact) => make('span', {}, fact)));
  }
  /** Nobody knows when it is over, so the bar stands for the time and never fills. */
  #drawTime() {
    if (!this.#wait) return;
    const minutes = (Date.now() - this.#wait.since) / 60_000;
    this.#wait.element.querySelector('.bar span').style.width = `${Math.min(95, (minutes / 20) * 100 + 2)}%`;
    this.#wait.element.querySelector('.time').textContent = minutes < 1 ? t('It has just begun.', 'Es hat gerade angefangen.') : t(`${Math.floor(minutes)} min so far`, `Bisher ${Math.floor(minutes)} Min.`);
  }
}
