// The operator's texts: the privacy notice, the imprint and the
// terms of use. Each is a file the operator names (PRIVACY_FILE, IMPRINT_FILE, TERMS_FILE), checked
// when the configuration is read (config.ts, parseOperatorFile), read once at start, served as written
// at `GET /api/<text>` to anyone (codes-api.ts, auth.ts), and named in the start's banner (main.ts).
// What the start says of a text it has not, and of an account whose handle is one of its addresses,
// is here too. One list, OPERATOR_TEXT_SPECS: a further text is one more entry in it.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import type { AccountStore } from './accounts.ts';
import type { HubConfig } from './config.ts';
import { OPERATOR_TEXT_ADDRESSES, type OperatorText } from './shared/types.ts';

/** The setting that names a text's file. */
export type OperatorFileSetting = 'PRIVACY_FILE' | 'IMPRINT_FILE' | 'TERMS_FILE';

export interface OperatorTextSpec {
  id: OperatorText;
  setting: OperatorFileSetting;
  /** Its name in the hub's own words: its 404 and its lines in the log. */
  name: string;
  /** Its line in the start's banner, padded as the banner's other names are. */
  banner: string;
  /** Its file, as the configuration has it; null or left out without one. */
  file(config: HubConfig): string | null | undefined;
  /**
   * The line the start logs, at every start, where anyone may register (REGISTRATION=open) and the
   * server has no such text; none for the privacy notice,
   * without which such a server does not start at all.
   */
  noneWhileOpen?: string;
  /**
   * Whether the start names an account whose handle is one of the text's addresses, made while that
   * handle was free; no account holds the privacy notice's address.
   */
  namesAccounts: boolean;
}

/** In the order of the start's banner. */
export const OPERATOR_TEXT_SPECS: readonly OperatorTextSpec[] = [
  { id: 'privacy', setting: 'PRIVACY_FILE', name: 'privacy notice', banner: 'Privacy   ', file: (config) => config.privacyFile, namesAccounts: false },
  {
    id: 'imprint',
    setting: 'IMPRINT_FILE',
    name: 'imprint',
    banner: 'Imprint   ',
    file: (config) => config.imprintFile,
    noneWhileOpen: "imprint.none: anyone may register here (REGISTRATION=open) and IMPRINT_FILE is not set, so no page links an imprint; whether one is needed is the operator's to know",
    namesAccounts: true,
  },
  {
    id: 'terms',
    setting: 'TERMS_FILE',
    name: 'terms of use',
    banner: 'Terms     ',
    file: (config) => config.termsFile,
    noneWhileOpen: "terms.none: anyone may register here (REGISTRATION=open) and TERMS_FILE is not set, so nobody accepts terms of use when an account is made; whether the server needs them is the operator's to know",
    namesAccounts: true,
  },
];

/** A text as the hub read it at start: as written, and the SHA-256 of its bytes (hex), which an acceptance of the terms keeps. */
export interface OperatorTextFile {
  text: string;
  hash: string;
}

export type OperatorTexts = Readonly<Record<OperatorText, OperatorTextFile | null>>;

/** A text's file, read once (a changed file shows after a restart); null without one. */
export function readOperatorFile(file: string | null | undefined): OperatorTextFile | null {
  if (!file) return null;
  const bytes = fs.readFileSync(file);
  return { text: bytes.toString('utf8'), hash: createHash('sha256').update(bytes).digest('hex') };
}

/** Every text of the configuration, read at start. */
export function readOperatorTexts(config: HubConfig): OperatorTexts {
  const texts = {} as Record<OperatorText, OperatorTextFile | null>;
  for (const spec of OPERATOR_TEXT_SPECS) texts[spec.id] = readOperatorFile(spec.file(config));
  return texts;
}

/** The paths of the texts, which anyone may read (auth.ts). */
export const OPERATOR_TEXT_PATHS: ReadonlySet<string> = new Set(OPERATOR_TEXT_SPECS.map((spec) => `/api/${spec.id}`));

/**
 * What the start says of the texts: that a server open
 * to anyone has no imprint or no terms, and which account made before has a handle that is one of a
 * text's addresses (it keeps its handle and still signs in; the address is the text's).
 */
export function logOperatorTexts(config: HubConfig, accounts: Pick<AccountStore, 'byHandle'>, log: (line: string) => void): void {
  for (const spec of OPERATOR_TEXT_SPECS) {
    if (spec.noneWhileOpen && config.registration === 'open' && !spec.file(config)) log(spec.noneWhileOpen);
    if (!spec.namesAccounts) continue;
    for (const handle of OPERATOR_TEXT_ADDRESSES[spec.id]) {
      if (accounts.byHandle(handle)) log(`${spec.id}.handle: the account "${handle}" has a handle that is an address of the ${spec.name} (/${handle}); the address shows the ${spec.name}, and the account has no page there`);
    }
  }
}
