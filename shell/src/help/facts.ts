// What the page may know of the server without a session, for the help's texts, and which part's text depends on what of it.

import type { HelpPartId } from '../i18n/help/parts.ts';
import type { HelpFacts } from '../i18n/help/writing.ts';
import type { Registration, SigninOptions } from '../server/index.ts';

/** What the page knows when it could not ask. */
export const UNKNOWN_FACTS: HelpFacts = {
  app: null,
  mail: null,
  telegram: null,
  devices: null,
  registration: null,
  ownComputer: null,
  managedOnRequest: null,
  passkeys: null,
  mailboxes: null,
  serverAi: null,
  voice: null,
  pages: null,
  privacy: null,
  imprint: null,
  terms: null,
  galleryProposals: null,
  apps: null,
  otherServers: null,
  events: null,
};

/** The facts of the sign-in options; all unknown without an answer. */
export function helpFacts(options: SigninOptions | null): HelpFacts {
  if (!options) return UNKNOWN_FACTS;
  // Open registration needs mail: without it, nobody can open an account by themselves.
  const registration: Registration = options.registration === 'open' && !options.codes ? 'invite' : options.registration;
  return {
    app: options.appName || null,
    mail: options.codes,
    telegram: options.telegram === true,
    devices: options.devices === true,
    registration,
    ownComputer: options.workspaceMode === 'byo' || options.workspaceMode === 'hybrid',
    managedOnRequest: options.workspaceMode === 'hybrid',
    passkeys: options.passkeys === true,
    mailboxes: options.mailboxes === true,
    serverAi: options.serverAi === true,
    voice: options.voice === true,
    pages: options.pages === true,
    privacy: options.privacy,
    imprint: options.imprint,
    terms: options.terms === true,
    galleryProposals: options.galleryProposals === true,
    apps: options.apps === true,
    otherServers: options.otherServers === true,
    events: options.events === true,
  };
}

/** Which facts each part's text depends on; the browser test runs each on servers with and without them. */
export const HELP_DEPENDS: Record<HelpPartId, readonly (keyof HelpFacts)[]> = {
  tiles: [],
  gallery: ['galleryProposals'],
  arranging: [],
  folders: [],
  agent: ['ownComputer', 'managedOnRequest', 'mailboxes', 'serverAi'],
  chats: ['voice'],
  now: ['mail', 'telegram', 'devices'],
  notices: ['devices'],
  sharing: ['pages', 'otherServers'],
  look: [],
  wall: [],
  account: ['mail', 'telegram', 'devices', 'passkeys', 'registration', 'ownComputer', 'terms', 'apps', 'otherServers'],
  'own-computer': ['ownComputer', 'managedOnRequest', 'serverAi'],
  keyboard: [],
  'who-reads-what': ['mail', 'telegram', 'devices', 'voice', 'ownComputer', 'serverAi', 'otherServers', 'events'],
  'more-help': ['mail', 'registration', 'privacy', 'imprint'],
};
