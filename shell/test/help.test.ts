// The help: both languages hold the same parts on every kind of server, each short in the help
// itself and whole on its own page; the groups hold every part once; an address below the help's leads
// to a part's page, whose headings have the same addresses in both languages; the search finds a word
// in both languages and says where; what a server does not offer is left out, and what the page could not
// ask about says "if your server offers it"; and every label the help takes from the page is a
// sentence the page itself uses, with its German, and named in both languages alike.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { helpAddress } from '../src/help/address.ts';
import { HELP_DEPENDS, helpFacts, UNKNOWN_FACTS } from '../src/help/facts.ts';
import { helpPlaces, searchHelp, sections } from '../src/help/search.ts';
import type { SigninOptions } from '../src/server/index.ts';
import { de } from '../src/i18n/de.ts';
import { helpDe } from '../src/i18n/help/de.ts';
import { helpEn } from '../src/i18n/help/en.ts';
import { HELP_GROUPS, HELP_PARTS } from '../src/i18n/help/parts.ts';
import type { HelpFacts, HelpText, HelpWriter } from '../src/i18n/help/writing.ts';
import { loadGerman, setLanguage } from '../src/i18n/index.ts';
import { settingsPlace } from '../src/words/settings-place.ts';
import { scanFile, scanShell, SHELL_SRC, type Scan } from './i18n-scan.ts';

// The German catalog is a file of its own in the page; here it is loaded once, before the first switch to German.
beforeAll(loadGerman);

const WRITERS: [string, 'en' | 'de', HelpWriter][] = [
  ['English', 'en', helpEn],
  ['German', 'de', helpDe],
];

/** Every kind of server the sign-in options can describe. */
function servers(): SigninOptions[] {
  const out: SigninOptions[] = [];
  for (const codes of [true, false])
    for (const telegram of [true, false])
      for (const registration of ['open', 'invite', 'closed'] as const)
        for (const workspaceMode of ['provisioned', 'byo', 'hybrid'] as const)
          for (const passkeys of [true, false])
            for (const pages of [true, false])
              for (const privacy of [true, false])
                for (const imprint of [true, false])
                  for (const proposals of [true, false])
                  for (const mailboxes of [true, false])
                  out.push({
                    addresses: codes,
                    codes,
                    privacy,
                    imprint,
                    appName: 'Example',
                    registration,
                    workspaceMode,
                    // The help says nothing of how many are left.
                    accountsLeft: registration === 'open' ? 12 : null,
                    ...(passkeys ? { passkeys: true as const } : {}),
                    ...(telegram ? { telegram: true as const } : {}),
                    ...(pages ? { pages: true as const } : {}),
                    ...(proposals ? { galleryProposals: true as const } : {}),
                    ...(mailboxes ? { mailboxes: true as const } : {}),
                    // Notifications on devices go with the gallery's App here, so that the loops stay as many:
                    // every pair of Telegram and devices is among them.
                    ...(proposals ? { devices: true as const } : {}),
                    // Apps with access go with pages, for the same reason.
                    ...(pages ? { apps: true as const } : {}),
                    // And so do other servers and the way out for events, with what they do not touch.
                    ...(passkeys ? { otherServers: true as const } : {}),
                    ...(imprint ? { events: true as const } : {}),
                    // And an open model of its own, with the privacy notice.
                    ...(privacy ? { serverAi: true as const } : {}),
                    // And speaking to the chats, with the mailbox.
                    ...(mailboxes ? { voice: true as const } : {}),
                  });
  return out;
}

/** The whole text of the help, as one string. */
const whole = (text: HelpText) => [text.lead, ...Object.values(text.groups), ...HELP_PARTS.flatMap((id) => [text.parts[id].title, text.parts[id].short, text.parts[id].body])].join('\n');

/** The words of a text as a reader counts them, without the marks of Markdown. */
const words = (text: string) => text.replace(/[*#`]/g, '').split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;

/** The help in `language`, its labels in that language, as the page renders it. */
function write(language: 'en' | 'de', writer: HelpWriter, facts: HelpFacts): HelpText {
  setLanguage(language);
  return writer(facts);
}

afterEach(() => setLanguage('en'));

describe('the parts', () => {
  it('copies for others: in the tile’s Share dialog; a server with the gallery’s App proposes after its admin looked, one without goes no further than its own gallery, in both languages', () => {
    const base = servers()[0]!;
    const withApp = helpFacts({ ...base, galleryProposals: true });
    const without = helpFacts({ ...base, galleryProposals: undefined });
    expect(write('en', helpEn, withApp).parts.gallery.body).toMatch(/\*\*Share\*\*.*\*\*Copies for others\*\*.*\*\*Suggest it for everyone\*\*.*admin.*username/s);
    expect(write('en', helpEn, without).parts.gallery.body).toMatch(/no further than this server’s gallery/);
    expect(write('de', helpDe, withApp).parts.gallery.body).toMatch(/\*\*Teilen\*\*.*\*\*Kopien für andere\*\*.*\*\*Für alle vorschlagen\*\*.*Admin.*Benutzername/s);
    expect(write('de', helpDe, without).parts.gallery.body).toMatch(/nicht weiter als bis in die Galerie dieses Servers/);
    // Nothing names the tile menu's entry that went.
    expect(write('en', helpEn, withApp).parts.tiles.body).not.toMatch(/Offer to the gallery/);
  });

  it('are the pages that the hub lets search engines find', () => {
    const { pages } = JSON.parse(fs.readFileSync(path.join(SHELL_SRC, '../../docs/test-vectors/help-pages.json'), 'utf8')) as { pages: string[] };
    expect(pages).toEqual(HELP_PARTS);
  });

  it('are the same in both languages, on every kind of server and on one the page could not ask', () => {
    const titles: Record<string, string[]> = {};
    for (const facts of [UNKNOWN_FACTS, ...servers().map(helpFacts)]) {
      for (const [name, language, writer] of WRITERS) {
        const text = write(language, writer, facts);
        expect(Object.keys(text.parts).sort(), name).toEqual([...HELP_PARTS].sort());
        expect(Object.keys(text.groups).sort(), name).toEqual(HELP_GROUPS.map((group) => group.id).sort());
        const shown = HELP_PARTS.map((id) => text.parts[id].title);
        // A heading never changes with the server: the part's address and its name stay together.
        titles[name] ??= shown;
        expect(shown, name).toEqual(titles[name]);
        expect(new Set(shown).size, `${name}: two parts with one heading`).toBe(HELP_PARTS.length);
        for (const id of HELP_PARTS) {
          const part = text.parts[id];
          expect(part.title.trim(), `${name} ${id}`).not.toBe('');
          expect(part.body.trim().length, `${name} ${id}`).toBeGreaterThan(40);
          for (const other of part.see ?? []) {
            expect(HELP_PARTS, `${name} ${id} points to ${other}`).toContain(other);
            expect(other, `${name} ${id} points to itself`).not.toBe(id);
          }
        }
        // The text the page renders: no place left unfilled, no "undefined", no empty item.
        expect(whole(text), name).not.toMatch(/undefined|null|\{[a-z]+\}|\n- *\n|\n- *$/);
        // And no heading on a part's page without a text under it.
        for (const id of HELP_PARTS) expect(text.parts[id].body, `${name} ${id}`).not.toMatch(/^# .*\n+(?:# |$(?![\s\S]))/m);
      }
    }
    // German is German: no heading is left in English.
    titles.English!.forEach((english, index) => expect(titles.German![index], english).not.toBe(english));
  });

  it('are short in the help itself, a few lines each, and the page of a long part has headings', () => {
    for (const facts of [UNKNOWN_FACTS, ...servers().map(helpFacts)]) {
      for (const [name, language, writer] of WRITERS) {
        const text = write(language, writer, facts);
        for (const id of HELP_PARTS) {
          const { short, body } = text.parts[id];
          expect(short.split('\n').every((line) => line.startsWith('- ')), `${name} ${id}`).toBe(true);
          expect(words(short), `${name} ${id}: too long for the short help, so it belongs on the part's page`).toBeLessThanOrEqual(60);
          if (words(body) > 400) expect(body, `${name} ${id}: long, without a heading`).toMatch(/^# /m);
        }
      }
    }
  });

  it('have headings with addresses on their pages, the same in both languages on every kind of server, none twice, and each with a text', () => {
    for (const facts of [UNKNOWN_FACTS, ...servers().map(helpFacts)]) {
      const [english, german] = WRITERS.map(([, language, writer]) => write(language, writer, facts)) as [HelpText, HelpText];
      for (const id of HELP_PARTS) {
        const shown = sections(english.parts[id].body);
        const ids = shown.map((section) => section.id);
        expect(sections(german.parts[id].body).map((section) => section.id), id).toEqual(ids);
        expect(new Set(ids).size, id).toBe(ids.length);
        // No heading's mark is left in what a person reads, and only the first section can stand without a heading.
        for (const [index, section] of [...shown, ...sections(german.parts[id].body)].entries()) {
          expect(section.body, `${id} ${section.id}`).not.toMatch(/^#|\{#/m);
          if (index % shown.length > 0) expect(section.title, `${id} ${section.id}`).toBeTruthy();
        }
        // An address on a part's page is never taken for one of the short help's parts.
        for (const address of ids) expect(address === null || /^[a-z-]+$/.test(address), `${id} ${address}`).toBe(true);
      }
    }
  });

  it('have the same clips in both languages, each at a heading of its page with what it shows, in a file a phone can load', () => {
    const clips = path.join(SHELL_SRC, 'clips');
    const shown = new Set<string>();
    for (const facts of [UNKNOWN_FACTS, ...servers().map(helpFacts)]) {
      const [english, german] = WRITERS.map(([, language, writer]) => write(language, writer, facts)) as [HelpText, HelpText];
      for (const id of HELP_PARTS) {
        const places = (text: HelpText) => Object.entries(text.parts[id].clips ?? {}).map(([address, { name }]) => [address, name]);
        expect(places(german), id).toEqual(places(english));
        const headings = sections(english.parts[id].body).map((section) => section.id);
        for (const [address, clip] of Object.entries(english.parts[id].clips ?? {})) {
          expect(headings, `${id}: a clip at no heading`).toContain(address);
          expect(words(clip.about), clip.name).toBeGreaterThan(10);
          // The clips are in English, which a German reader is told.
          expect(german.parts[id].clips![address]!.about, clip.name).toMatch(/auf Englisch/);
          shown.add(clip.name);
        }
      }
    }
    // The one at /about (page/AboutPage.tsx).
    shown.add('minute');
    // Every clip that ships is shown, and each is a film of under 1 MB with a small picture.
    expect(fs.readdirSync(clips).sort()).toEqual([...shown].flatMap((name) => [`${name}.jpg`, `${name}.mp4`]).sort());
    for (const name of shown) {
      expect(fs.statSync(path.join(clips, `${name}.mp4`)).size, name).toBeLessThan(1_000_000);
      expect(fs.statSync(path.join(clips, `${name}.jpg`)).size, name).toBeLessThan(100_000);
    }
  });

  it('are each in one group, and each has a page below the help’s two addresses', () => {
    expect(new Set(HELP_PARTS).size).toBe(HELP_PARTS.length);
    expect(HELP_GROUPS.flatMap((group) => [...group.parts])).toEqual([...HELP_PARTS]);
    for (const base of ['/help', '/hilfe']) {
      for (const at of [base, `${base}/`]) expect(helpAddress(at), at).toEqual({ base, part: null });
      for (const id of HELP_PARTS) for (const at of [`${base}/${id}`, `${base}/${id}/`]) expect(helpAddress(at), at).toEqual({ base, part: id });
      // An address that names no part shows the short help, not an empty page.
      expect(helpAddress(`${base}/nothing-here`)).toEqual({ base, part: null });
    }
    for (const at of ['/', '/helper', '/helpful/tiles', '/help/tiles/more', '/settings/help', '/p/help']) expect(helpAddress(at), at).toBeNull();
  });

  it('names for each part the facts of the server its text depends on', () => {
    expect(Object.keys(HELP_DEPENDS).sort()).toEqual([...HELP_PARTS].sort());
    for (const facts of Object.values(HELP_DEPENDS)) for (const fact of facts) expect(Object.keys(UNKNOWN_FACTS)).toContain(fact);
  });
});

describe('the search', () => {
  const find = (language: 'en' | 'de', query: string, facts: HelpFacts = helpFacts(servers()[0]!)) => {
    const writer = language === 'en' ? helpEn : helpDe;
    return searchHelp(helpPlaces(write(language, writer, facts)), query);
  };
  const at = (found: ReturnType<typeof find>) => found.map(({ place }) => `${place.part}${place.id ? `#${place.id}` : ''}`);

  it('finds a part by its name, a heading, and a word in the text, the best first', () => {
    expect(at(find('en', 'folders'))[0]).toBe('folders');
    expect(at(find('de', 'Ordner'))[0]).toBe('folders');
    expect(at(find('en', 'public link'))[0]).toBe('sharing#public-link');
    expect(at(find('de', 'öffentlicher Link'))[0]).toBe('sharing#public-link');
    expect(at(find('en', 'passkey'))).toContain('account#signing-in');
    // Words of several: the part's name counts for one of them.
    expect(at(find('en', 'account delete'))).toContain('account#leaving');
    expect(at(find('de', 'Konto löschen'))[0]).toBe('account#leaving');
  });

  it('minds neither capitals nor marks nor hyphens, and shows the words around what it found as they are written', () => {
    expect(at(find('de', 'OFFENTLICHER'))).toEqual(at(find('de', 'öffentlicher')));
    const [hit] = find('de', 'schlussel');
    expect(hit!.match).toBe('Schlüssel');
    expect(hit!.place.text).toContain(`${hit!.before.replace('…\u00a0', '')}${hit!.match}${hit!.after.replace('\u00a0…', '')}`);
    const mail = find('en', 'email').find(({ match }) => match !== '');
    expect(mail!.match.toLowerCase()).toBe('e-mail');
    // A question in full words finds what has the most of them.
    expect(find('en', 'how do I change the background picture').length).toBeGreaterThan(0);
  });

  it('finds nothing for nothing, for a word the help does not have, and for what the server does not offer; and never more than eight', () => {
    for (const query of ['', '   ', 'xyzzy']) expect(find('en', query)).toEqual([]);
    const without = helpFacts({ ...servers()[0]!, telegram: undefined });
    expect(find('en', 'Telegram', without)).toEqual([]);
    expect(find('en', 'Telegram').length).toBeGreaterThan(0);
    expect(find('en', 'tile')).toHaveLength(8);
  });

  it('reads the texts without the marks of Markdown', () => {
    for (const [name, language, writer] of WRITERS)
      for (const place of helpPlaces(write(language, writer, UNKNOWN_FACTS))) expect(place.text, `${name} ${place.part}`).not.toMatch(/\*\*|`|\\|\{#/);
  });
});

describe('true for this server', () => {
  const spoken = {
    en: { unknown: /if your server|where your server/i, telegram: /telegram/i, mail: /mail/i, mailbox: /mailbox/i, voice: /microphone/i, passkey: /passkey/i, imprint: /imprint/i, privacy: /privacy notice/i },
    de: { unknown: /wenn dein Server|wo dein Server/i, telegram: /telegram/i, mail: /e-mail/i, mailbox: /postfach/i, voice: /mikrofon/i, passkey: /passkey/i, imprint: /impressum/i, privacy: /datenschutz/i },
  };

  it('leaves out what the server does not offer, and never says "if your server offers it" where the page knows', () => {
    for (const options of servers()) {
      const facts = helpFacts(options);
      for (const [name, language, writer] of WRITERS) {
        const text = write(language, writer, facts);
        const all = whole(text);
        const said = `${name} on ${JSON.stringify(options)}`;
        expect(all, said).not.toMatch(spoken[language].unknown);
        if (!options.telegram) expect(all, said).not.toMatch(spoken[language].telegram);
        // Mail is spoken of where the server sends it, or where a mailbox can be connected.
        if (!options.codes && !options.mailboxes) expect(all, said).not.toMatch(spoken[language].mail);
        expect(spoken[language].mailbox.test(all), `${said}: the mailbox`).toBe(options.mailboxes === true);
        for (const part of ['chats', 'who-reads-what'] as const) expect(spoken[language].voice.test(text.parts[part].body), `${said}: speaking in ${part}`).toBe(options.voice === true);
        if (!options.passkeys) expect(all, said).not.toMatch(spoken[language].passkey);
        // Where help ends, it points to the operator through the imprint, where there is one.
        expect(spoken[language].imprint.test(all), `${said}: the imprint`).toBe(options.imprint);
        expect(spoken[language].imprint.test(text.parts['more-help'].body), `${said}: the imprint`).toBe(options.imprint);
        expect(spoken[language].privacy.test(all), `${said}: the privacy notice`).toBe(options.privacy);
        setLanguage(language);
        const pageLabels = ['Show my page', 'On my page', settingsPlace('page')];
        for (const label of pageLabels) {
          const shown = language === 'de' ? (de[label as keyof typeof de] ?? label) : label;
          if (!options.pages) expect(all, `${said}: ${label}`).not.toContain(shown);
          else expect(text.parts.sharing.body, `${said}: ${label}`).toContain(shown);
        }
        const own = language === 'de' ? de['Run it on your own computer'] : 'Run it on your own computer';
        if (options.workspaceMode === 'provisioned') expect(text.parts['own-computer'].body, said).not.toContain(own);
        else expect(text.parts['own-computer'].body, said).toContain(own);
        const managed = language === 'de' ? de['Run it on this server'] : 'Run it on this server';
        expect(text.parts['own-computer'].body.includes(managed), said).toBe(options.workspaceMode === 'hybrid');
        // Connecting an AI from the First steps card, by where its workspace comes from: made on request, on the person's own computer, or there already.
        const shownAs = (key: keyof typeof de) => (language === 'de' ? de[key] : key);
        const agent = text.parts.agent.body;
        expect(agent, `${said}: the offer`).toContain(shownAs('Connect your AI'));
        expect(/minute/i.test(agent), `${said}: the server makes the workspace`).toBe(options.workspaceMode === 'hybrid');
        expect(agent.includes(shownAs('Show me the steps')), `${said}: a workspace of one's own first`).toBe(options.workspaceMode === 'byo');
        expect(text.parts['own-computer'].body.includes(shownAs('Keep my board here')), `${said}: the way back`).toBe(options.workspaceMode !== 'provisioned');
        const signup = language === 'de' ? de['Create a board'] : 'Create a board';
        expect(text.parts.account.body.includes(signup), said).toBe(options.registration === 'open' && options.codes);
        // A tile's lines for the phone: spoken of where Telegram or notifications on devices reach it, in words that fit what there is.
        const phone = language === 'de' ? de['Also send its Today lines to my phone'] : 'Also send its Today lines to my phone';
        expect(text.parts.now.body.includes(phone), `${said}: the phone switch`).toBe(Boolean(options.telegram || options.devices));
        if (options.devices) expect(text.parts.now.body, `${said}: devices`).toMatch(language === 'de' ? /als Mitteilung an die Geräte/ : /as a notification to the devices/);
        else expect(text.parts.now.body, `${said}: no devices`).not.toMatch(language === 'de' ? /Mitteilung/ : /notification/);
      }
    }
  });

  it('says "if your server offers it" where the page could not ask', () => {
    for (const [name, language, writer] of WRITERS) {
      const text = write(language, writer, UNKNOWN_FACTS);
      expect(whole(text), name).toMatch(spoken[language].unknown);
      for (const id of ['own-computer', 'account'] as const) expect(text.parts[id].body, `${name} ${id}`).toMatch(spoken[language].unknown);
    }
  });

  it('names the server by its name, and without one says "your server"', () => {
    setLanguage('en');
    expect(helpEn(helpFacts(servers()[0]!)).lead).toContain('Example');
    expect(helpEn(UNKNOWN_FACTS).parts['more-help'].body).toContain('your server');
    setLanguage('de');
    expect(helpDe(UNKNOWN_FACTS).parts['more-help'].body).toContain('deines Servers');
  });

  it('apps with access: where the server lets them in, the address, the rights and removing them; elsewhere that it does not; unknown, if it does', () => {
    const base = servers()[0]!;
    const on = helpFacts({ ...base, apps: true });
    const off = helpFacts({ ...base, apps: undefined });
    expect(on.apps).toBe(true);
    expect(off.apps).toBe(false);
    for (const [name, language, writer] of WRITERS) {
      setLanguage(language);
      const label = (key: keyof typeof de) => (language === 'de' ? de[key] : key);
      const place = language === 'de' ? `${de['Settings, {entry}'].replace('{entry}', de['Apps with access'])}` : 'Settings, Apps with access';
      const yes = write(language, writer, on).parts.account.body;
      for (const shown of [place, label('Your board’s address for apps'), label('What it may do'), label('Remove access')]) expect(yes, `${name}: ${shown}`).toContain(shown);
      expect(yes, name).toMatch(/MCP/);
      const no = write(language, writer, off).parts.account.body;
      expect(no, name).not.toContain(place);
      expect(no, name).toMatch(language === 'de' ? /kann keine eigene KI-App/ : /no AI app of your own/);
      const unknown = write(language, writer, UNKNOWN_FACTS).parts.account.body;
      expect(unknown, name).toMatch(language === 'de' ? /Wenn dein Server es anbietet, kannst du eine eigene KI-App/ : /If your server offers it, you can let an AI app/);
    }
  });

  it('other servers: the full address, the press that shares, the mark, taking and the record; elsewhere none of it; unknown, if it does', () => {
    const base = servers()[0]!;
    for (const [name, language, writer] of WRITERS) {
      const facts = (otherServers: true | undefined) => helpFacts({ ...base, otherServers });
      setLanguage(language);
      const label = (key: keyof typeof de) => (language === 'de' ? de[key] : key);
      const others = language === 'de' ? /anderen (Tilee-)?Server/ : /(another|other) (Tilee )?server/;
      const yes = write(language, writer, facts(true)).parts;
      const section = sections(yes.sharing.body).find(({ id }) => id === 'other-servers')?.body ?? '';
      for (const shown of ['mira@mira.example', label('Yes, share it'), label('unproven'), label('Take it'), label('No, thanks'), label('With other servers')]) expect(section, `${name}: ${shown}`).toContain(shown);
      for (const id of ['who-reads-what', 'account'] as const) expect(yes[id].body, `${name} ${id}`).toMatch(others);
      const no = write(language, writer, facts(undefined));
      for (const id of ['sharing', 'who-reads-what'] as const) expect(no.parts[id].body, `${name} ${id}`).not.toMatch(others);
      expect(no.parts.account.body, name).toMatch(language === 'de' ? /schicken kann man an sie nichts/ : /nothing can be sent to it/);
      const unknown = write(language, writer, UNKNOWN_FACTS).parts.sharing.body;
      expect(unknown, name).toMatch(language === 'de' ? /Wenn dein Server es anbietet, kannst du ein Tile auch mit jemandem teilen/ : /If your server offers it, you can also share a tile with somebody/);
    }
  });

  it('a program that watches over the server: what it learns and what it never does, where there is one; elsewhere nothing; unknown, if there is', () => {
    const base = servers()[0]!;
    for (const [name, language, writer] of WRITERS) {
      const section = (facts: HelpFacts) => sections(write(language, writer, facts).parts['who-reads-what'].body).find(({ id }) => id === 'monitoring')?.body;
      const never = language === 'de' ? /Es erfährt nie, was in einem Tile, einer Nachricht oder einer Notiz steht/ : /It never learns what is in a tile, a message or a note/;
      expect(section(helpFacts({ ...base, events: true })), name).toMatch(never);
      expect(section(helpFacts({ ...base, events: true, otherServers: undefined })), name).not.toMatch(language === 'de' ? /anderen Server/ : /other server/);
      expect(section(helpFacts({ ...base, events: undefined })), name).toBeUndefined();
      expect(section(UNKNOWN_FACTS), name).toMatch(never);
    }
  });

  it('a server that is open to anyone but sends no mail is not one anyone can join', () => {
    const facts = helpFacts({ addresses: false, codes: false, privacy: false, imprint: false, appName: 'Example', registration: 'open', workspaceMode: 'byo', accountsLeft: 12 });
    expect(facts.registration).toBe('invite');
    expect(facts.ownComputer).toBe(true);
    expect(facts.managedOnRequest).toBe(false);
  });
});

describe('the page’s own labels', () => {
  const page = scanShell();
  const used = new Set(page.keys.map((found) => found.text));
  const labelsOf = (file: string): string[] => {
    const scan: Scan = { keys: [], dynamic: [], untranslated: [], strings: new Set() };
    const full = path.join(SHELL_SRC, 'i18n', 'help', file);
    scanFile(full, fs.readFileSync(full, 'utf8'), scan);
    expect(scan.dynamic, file).toEqual([]);
    return [...new Set(scan.keys.map((found) => found.text))].sort();
  };

  it('are sentences the page uses elsewhere, each with its German, and both languages name the same ones', () => {
    const english = labelsOf('en.ts');
    const german = labelsOf('de.ts');
    expect(english.length).toBeGreaterThan(80);
    expect(german).toEqual(english);
    const catalog: Record<string, string> = de;
    for (const key of english) {
      expect(catalog[key], `no German for "${key}"`).toBeTruthy();
      expect(used.has(key), `"${key}" is named by the help but shown nowhere on the page`).toBe(true);
    }
  });

  it('are shown in the page’s language: the German help names the German labels', () => {
    setLanguage('de');
    const text = whole(helpDe(UNKNOWN_FACTS));
    expect(text).toContain(`**${de.Arrange}**`);
    expect(text).not.toContain('**Arrange**');
    setLanguage('en');
    expect(whole(helpEn(UNKNOWN_FACTS))).toContain('**Arrange**');
  });
});

describe('the terms of use', () => {
  afterEach(() => setLanguage('en'));

  for (const [language, writer, words, unknown] of [
    ['en', helpEn, /terms of use/i, /^If your server has terms of use/m],
    ['de', helpDe, /Nutzungsbedingungen/, /^Wenn dein Server Nutzungsbedingungen hat/m],
  ] as const) {
    it(`${language}: in the part on the account where the server has them, nowhere where it has none, and "if your server" where the page could not ask`, () => {
      setLanguage(language);
      const facts = (terms: boolean) => helpFacts({ ...servers()[0]!, terms: terms || undefined } as SigninOptions);
      const { body } = writer(facts(true)).parts.account;
      expect(body).toMatch(words);
      expect(body).not.toMatch(unknown);
      const without = Object.values(writer(facts(false)).parts).map((part) => `${part.title}\n${part.body}`);
      expect(without.join('\n')).not.toMatch(words);
      expect(writer(UNKNOWN_FACTS).parts.account.body).toMatch(unknown);
    });
  }
});
