// A question in Telegram (asks.ts, channels.ts): the hub's own words around it and a button for each
// answer, to somebody who was asked and whose chat is paired; and a prepared question to the person it is
// prepared for, with a button that sends it.
//
// - A button carries the question's id and the number of the answer, nothing else (at most 64 bytes are
//   allowed there). Whoever presses can send any data they like, so it is read strictly, and what it may do
//   is decided by the chat the press comes from (channels.ts, asks.ts), never by the data.
// - Everything in it that is somebody else's (the question, its answers, a name, a tile's title) is plain
//   text: no parse mode, and nothing Telegram would make a link or a command of. A question and its answers
//   hold none (asks.ts, ask_link); a name or a title that does is written without what makes it one.
// - The words are made when the message is sent, and again after a press, so that they say what is so then.

import { cleanName, linksInTelegram } from './line-tells.ts';
import { changeSaid, needSaid, seesSaid, timeSaid } from './ask-words.ts';
import type { Ask, Language, PreparedAsk } from './shared/types.ts';

/** A message with its buttons, as `sendMessage` and `editMessageText` take them beside the chat. */
export interface AskMessage {
  text: string;
  /** Rows of buttons; without any the message has none (any more). */
  buttons: { text: string; callback_data: string }[][];
}

/** What a press asks for: an answer to a question, or to send (1) or drop (0) a prepared one. */
export interface AskPress {
  id: string;
  prepared: boolean;
  value: number;
}

const PRESS = /^ask:((as|pa)_[A-Za-z0-9_-]{16}):(\d)$/;

/** What a button carries; Telegram takes at most 64 bytes of it. */
const pressOf = (id: string, value: number): string => `ask:${id}:${value}`;

/** What was pressed; null for anything that is no button of these. */
export function askPress(data: unknown): AskPress | null {
  const match = typeof data === 'string' ? PRESS.exec(data) : null;
  return match ? { id: match[1]!, prepared: match[2] === 'pa', value: Number(match[3]) } : null;
}

const WORDS = {
  en: {
    asks: '{name} asks: {text}',
    again: '{name} asks again: {text}',
    reminder: 'Reminder. {name} asks: {text}',
    tile: 'Tile “{title}”.',
    tileOf: 'Tile “{title}” of {owner}.',
    yours: 'Your answer: {answer}.',
    change: 'You can change it until this is settled.',
    settled: 'This is settled.',
    gone: 'This question is no longer there.',
    ready: 'Ready to send. Nobody has been asked yet.',
    question: '“{text}”',
    answers: 'Answers: {answers}.',
    to: 'To: {names}.',
    settledWhen: 'Settled when: {need}. Ends {until}.',
    settledWithout: 'Settled when: {need}.',
    onBoard: 'To change it, open your board.',
    ask: 'Ask {n} person|Ask {n} people',
    no: 'No',
    asked: 'Asked {names}: “{text}”',
    notAsked: 'Not asked: “{text}”',
    refused: 'It could not be sent from here. Look at it on your board.',
    late: 'Its time is over. Change it on your board.',
    fast: 'Too many at once. Try again in a moment.',
  },
  de: {
    asks: '{name} fragt: {text}',
    again: '{name} fragt noch einmal: {text}',
    reminder: 'Erinnerung. {name} fragt: {text}',
    tile: 'Kachel „{title}“.',
    tileOf: 'Kachel „{title}“ von {owner}.',
    yours: 'Deine Antwort: {answer}.',
    change: 'Du kannst sie ändern, bis das entschieden ist.',
    settled: 'Das ist entschieden.',
    gone: 'Diese Frage gibt es nicht mehr.',
    ready: 'Bereit zum Senden. Noch wurde niemand gefragt.',
    question: '„{text}“',
    answers: 'Antworten: {answers}.',
    to: 'An: {names}.',
    settledWhen: 'Entschieden, wenn: {need}. Endet {until}.',
    settledWithout: 'Entschieden, wenn: {need}.',
    onBoard: 'Ändern kannst du sie auf deinem Board.',
    ask: '{n} Person fragen|{n} Leute fragen',
    no: 'Nein',
    asked: 'Gefragt: {names}. „{text}“',
    notAsked: 'Nicht gefragt: „{text}“',
    refused: 'Von hier ging sie nicht hinaus. Sieh sie dir auf deinem Board an.',
    late: 'Ihre Zeit ist vorbei. Ändere sie auf deinem Board.',
    fast: 'Zu viele auf einmal. Versuch es gleich noch einmal.',
  },
} as const satisfies Record<Language, Record<string, string>>;

function word(language: Language, key: keyof (typeof WORDS)['en'], values: Record<string, string | number> = {}): string {
  const [one, other = one] = (WORDS[language][key] as string).split('|');
  return (values.n === 1 ? one! : other!).replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? ''));
}

/** A name or a title in the message: one line, and nothing in it that Telegram would make a link or a command of. */
function plainName(name: string): string {
  const clean = cleanName(name);
  return linksInTelegram(clean) ? cleanName(clean.replace(/[.。．｡:/@]/g, ' ')) : clean;
}

/** Short answers beside each other, longer ones below, so that none is cut on a phone. */
function rows(buttons: { text: string; callback_data: string }[]): AskMessage['buttons'] {
  return buttons.length <= 3 && buttons.every((button) => [...button.text].length <= 10) ? [buttons] : buttons.map((button) => [button]);
}

/** Null for a message in which Telegram would make a link of something, in spite of all: it is not sent there. */
const unlinked = (message: AskMessage): AskMessage | null => ([message.text, ...message.buttons.flat().map((button) => button.text)].some(linksInTelegram) ? null : message);

/** How the person comes to be asked: for the first time, once more by who asks, or reminded by the hub. */
export type AskedHow = 'asks' | 'again' | 'reminder';

/** The question for somebody who was asked, with their answer once they gave one, and without buttons once it is settled. */
export function askMessage(ask: Ask, how: AskedHow, language: Language): AskMessage | null {
  const [asker, owner, title] = [plainName(ask.asker), plainName(ask.owner), plainName(ask.title)];
  const given = ask.mine?.answer ?? null;
  const lines = [
    word(language, how, { name: asker, text: ask.text }),
    `${ask.ref.startsWith('@') ? word(language, 'tileOf', { title, owner }) : word(language, 'tile', { title })} ${seesSaid({ ...ask, asker, owner }, language)}`,
  ];
  if (given !== null) lines.push(`${word(language, 'yours', { answer: ask.answers[given]! })} ${word(language, ask.ending === null ? 'change' : 'settled')}`);
  else if (ask.ending !== null) lines.push(word(language, 'settled'));
  return unlinked({
    text: lines.join('\n\n'),
    buttons: ask.ending !== null ? [] : rows(ask.answers.map((answer, i) => ({ text: i === given ? `✓ ${answer}` : answer, callback_data: pressOf(ask.id, i) }))),
  });
}

/** A prepared question for the person it is prepared for: all of it, everyone it goes to, and the button that sends it. */
export function preparedMessage(prepared: PreparedAsk, language: Language, timeZone: string): AskMessage | null {
  const people = prepared.people.filter((person) => !person.not);
  if (people.length === 0) return null;
  const need = needSaid(prepared.need, prepared.answers[0]!, language);
  return unlinked({
    text: [
      word(language, 'ready'),
      word(language, 'question', { text: prepared.text }),
      [
        word(language, 'to', { names: people.map((person) => plainName(person.name)).join(', ') }),
        word(language, 'answers', { answers: prepared.answers.join(', ') }),
        prepared.until === null ? word(language, 'settledWithout', { need }) : word(language, 'settledWhen', { need, until: timeSaid(Date.parse(prepared.until), language, timeZone) }),
        ...(prepared.change ? [plainLine(changeSaid(prepared.change, prepared.answers[0]!, language))] : []),
        word(language, 'tile', { title: plainName(prepared.title) }),
      ].join('\n'),
      word(language, 'onBoard'),
    ].join('\n\n'),
    buttons: [
      [
        { text: word(language, 'ask', { n: people.length }), callback_data: pressOf(prepared.id, 1) },
        { text: word(language, 'no'), callback_data: pressOf(prepared.id, 0) },
      ],
    ],
  });
}

/** What a tile holds, in the hub's sentence, without what would be a link. */
const plainLine = (text: string): string => (linksInTelegram(text) ? text.replace(/[.。．｡:/@](?=\S)/g, ' ') : text);

/** What stands in the message once the prepared question is sent, or dropped. */
export function sentMessage(prepared: Pick<PreparedAsk, 'text'>, names: readonly string[] | null, language: Language): AskMessage {
  const text = names === null ? word(language, 'notAsked', { text: prepared.text }) : word(language, 'asked', { text: prepared.text, names: names.map(plainName).join(', ') });
  return { text, buttons: [] };
}

/** The message of a question that is no longer this person's to answer or to send: nothing of it stays. */
export const goneMessage = (language: Language): AskMessage => ({ text: word(language, 'gone'), buttons: [] });

/** The short word on the screen right after a press. */
export function pressSaid(what: 'settled' | 'gone' | 'refused' | 'late' | 'fast', language: Language): string;
export function pressSaid(what: 'yours', language: Language, answer: string): string;
export function pressSaid(what: 'settled' | 'gone' | 'refused' | 'late' | 'fast' | 'yours', language: Language, answer = ''): string {
  return word(language, what, { answer });
}
