// Every mail the hub sends, in English and in German. This
// file is meant to be read from top to bottom: each mail with its subject and its text, the English
// first and the German below it (ours: "du", short). Change a text here and
// nowhere else; hub/test/mail.test.ts checks that both languages have the same places.
//
// {app} is APP_NAME, {code} the code as `1234 5678`, {handle} the account's handle, {masked} an
// address with all but its first letter and its domain hidden (a•••@example.org), {origin} the
// board's address (PUBLIC_ORIGIN). A mail is in the language of the page that asked for it, or of
// the account it goes to; the reports to the administrators and the test mail are
// English only.
//
// No mail carries a link that signs anyone in, or anything of the account but what is written here.

import type { Language } from './shared/types.ts';

interface MailText {
  subject: string;
  /** Paragraphs, one per line of the text; an empty string is an empty line. */
  lines: readonly string[];
}

/** The last paragraph of every mail. */
export const FOOTER: Record<Language, string> = {
  en: "This address doesn't receive replies. Questions? Ask the person who invited you to {app}.",
  de: 'An diese Adresse kannst du nicht antworten. Fragen? Wende dich an die Person, die dich zu {app} eingeladen hat.',
};

/** The code mail, for each purpose of a code. */
export const CODE_MAIL: Record<Language, { subject: string; hello: string; purpose: Record<'signup' | 'reset' | 'address', string>; enter: string; ignore: string; resetKept: string; never: string }> = {
  en: {
    subject: '{code} is your {app} code',
    hello: 'Hello,',
    purpose: {
      signup: 'here is the code to confirm your e-mail address for {app}:',
      reset: 'here is the code to set a new password for your {app} board:',
      address: 'here is the code to confirm this address for your {app} board:',
    },
    enter: 'Enter it on the page where you asked for it. It works for 10 minutes.',
    ignore: "If you didn't ask for it, you can ignore this e-mail.",
    resetKept: 'Your password stays as it is.',
    never: 'Never give this code to anyone. {app} will never ask you for it, not by phone, not in a chat and not by e-mail.',
  },
  de: {
    subject: '{code} ist dein Code für {app}',
    hello: 'Hallo,',
    purpose: {
      signup: 'hier ist der Code, mit dem du deine E-Mail-Adresse für {app} bestätigst:',
      reset: 'hier ist der Code, mit dem du ein neues Passwort für dein Board bei {app} festlegst:',
      address: 'hier ist der Code, mit dem du diese Adresse für dein Board bei {app} bestätigst:',
    },
    enter: 'Gib ihn auf der Seite ein, auf der du ihn angefordert hast. Er gilt 10 Minuten.',
    ignore: 'Wenn du ihn nicht angefordert hast, kannst du diese E-Mail ignorieren.',
    resetKept: 'Dein Passwort bleibt, wie es ist.',
    never: 'Gib diesen Code niemandem weiter. {app} fragt dich nie danach, nicht am Telefon, nicht im Chat und nicht per E-Mail.',
  },
};

/** The other mails to a person: instead of a code, and notices about the account. */
export const NOTICE_MAILS = {
  /** Registering with an address that already belongs to an account, instead of a code. */
  'invitation-taken': {
    en: {
      subject: 'About your {app} invitation',
      lines: [
        'Someone used a {app} invitation to register with this address, which already belongs to a board. If that was you, sign in with this address and your password, or choose "Forgot your password?" on the sign-in page. If it wasn\'t you, you can ignore this e-mail.',
      ],
    },
    de: {
      subject: 'Deine Einladung zu {app}',
      lines: [
        'Jemand hat eine Einladung zu {app} benutzt, um sich mit dieser Adresse zu registrieren. Zu dieser Adresse gibt es aber schon ein Board. Warst du das, dann melde dich mit dieser Adresse und deinem Passwort an, oder wähle auf der Anmeldeseite „Passwort vergessen?“. Wenn nicht, kannst du diese E-Mail ignorieren.',
      ],
    },
  },
  /** Open registration with an address that already belongs to an account, instead of a code. */
  'signup-taken': {
    en: {
      subject: 'About your {app} account',
      lines: [
        'Someone tried to create a {app} account with this address, which already belongs to a board. If that was you, sign in with this address and your password, or choose "Forgot your password?" on the sign-in page. If it wasn\'t you, you can ignore this e-mail.',
      ],
    },
    de: {
      subject: 'Dein Konto bei {app}',
      lines: [
        'Jemand hat versucht, mit dieser Adresse ein Konto bei {app} zu erstellen. Zu dieser Adresse gibt es aber schon ein Board. Warst du das, dann melde dich mit dieser Adresse und deinem Passwort an, oder wähle auf der Anmeldeseite „Passwort vergessen?“. Wenn nicht, kannst du diese E-Mail ignorieren.',
      ],
    },
  },
  /** A workspace of the person's own first connected with a new token. */
  'workspace-connected': {
    en: {
      subject: 'A workspace was connected to your {app} board',
      lines: [
        'A workspace of your own was connected to your board @{handle} at {time} (UTC), with a token made in Settings, Workspace.',
        'Whoever runs that workspace sees your chats with the agents, the files you attach and the codes of your AI sign-ins, and can change your board and what others see of it.',
        'If this was not you, change your password at once: that ends the token. Then look in Settings, Workspace.',
      ],
    },
    de: {
      subject: 'Mit deinem Board bei {app} wurde ein Arbeitsbereich verbunden',
      lines: [
        'Mit deinem Board @{handle} wurde um {time} (UTC) ein eigener Arbeitsbereich verbunden, mit einem Token aus Einstellungen, Arbeitsbereich.',
        'Wer diesen Arbeitsbereich betreibt, sieht deine Chats mit den Agenten, die Dateien, die du anhängst, und die Codes deiner KI-Anmeldungen, und kann dein Board ändern und was andere davon sehen.',
        'Warst du das nicht, ändere sofort dein Passwort: das beendet das Token. Sieh dann unter Einstellungen, Arbeitsbereich nach.',
      ],
    },
  },
  /** After a new password was set with a code. */
  'password-changed': {
    en: {
      subject: 'Your {app} password was changed',
      lines: ["The password of the {app} board @{handle} was changed just now, with a code sent to this address. If that wasn't you, ask the person who runs {app} for help at once."],
    },
    de: {
      subject: 'Dein Passwort für {app} wurde geändert',
      lines: ['Das Passwort des Boards @{handle} bei {app} wurde gerade geändert, mit einem Code an diese Adresse. Warst du das nicht, dann bitte sofort die Person, die {app} betreibt, um Hilfe.'],
    },
  },
  /** After a new password was set with a code, when it removed passkeys. */
  'password-changed-passkeys': {
    en: {
      subject: 'Your {app} password was changed',
      lines: [
        "The password of the {app} board @{handle} was changed just now, with a code sent to this address. If that wasn't you, ask the person who runs {app} for help at once.",
        'Its passkeys were removed with it, as with every new password. Add them again in Settings, Passkeys, if you want them.',
      ],
    },
    de: {
      subject: 'Dein Passwort für {app} wurde geändert',
      lines: [
        'Das Passwort des Boards @{handle} bei {app} wurde gerade geändert, mit einem Code an diese Adresse. Warst du das nicht, dann bitte sofort die Person, die {app} betreibt, um Hilfe.',
        'Seine Passkeys wurden dabei entfernt, wie bei jedem neuen Passwort. Füge sie unter Einstellungen, Passkeys, wieder hinzu, wenn du sie möchtest.',
      ],
    },
  },
  /** After a new password was set with the administrator's link, when it removed passkeys. */
  'passkeys-ended': {
    en: {
      subject: 'Your {app} password was set anew',
      lines: [
        'The password of the {app} board @{handle} was set anew just now, with a link from the person who runs {app}. Its passkeys were removed with it, as with every new password: add them again in Settings, Passkeys, if you want them.',
        "If that wasn't you, ask the person who runs {app} for help at once.",
      ],
    },
    de: {
      subject: 'Dein Passwort für {app} wurde neu festgelegt',
      lines: [
        'Das Passwort des Boards @{handle} bei {app} wurde gerade neu festgelegt, mit einem Link von der Person, die {app} betreibt. Seine Passkeys wurden dabei entfernt, wie bei jedem neuen Passwort: Füge sie unter Einstellungen, Passkeys, wieder hinzu, wenn du sie möchtest.',
        'Warst du das nicht, dann bitte sofort die Person, die {app} betreibt, um Hilfe.',
      ],
    },
  },
  /**
   * A passkey was added. Without its name, which is text that whoever added it
   * chose: a mail about the account's safety carries only the hub's own words.
   */
  'passkey-added': {
    en: {
      subject: 'A passkey was added to your {app} board',
      lines: [
        'A passkey was added to the {app} board @{handle} just now. It signs in to the board without a password, on the device that holds it.',
        'If that wasn\'t you, someone knows your password: choose "Forgot your password?" on the sign-in page at once. A new password signs out every session and removes every passkey and every sign-in with another service from the board. Or ask the person who runs {app} for help.',
      ],
    },
    de: {
      subject: 'Zu deinem Board bei {app} wurde ein Passkey hinzugefügt',
      lines: [
        'Zum Board @{handle} bei {app} wurde gerade ein Passkey hinzugefügt. Mit ihm meldet man sich ohne Passwort beim Board an, auf dem Gerät, auf dem er liegt.',
        'Warst du das nicht, dann kennt jemand dein Passwort: Wähle sofort auf der Anmeldeseite „Passwort vergessen?“. Ein neues Passwort meldet alle Sitzungen ab und entfernt alle Passkeys und alle Anmeldungen über andere Dienste vom Board. Oder bitte die Person, die {app} betreibt, um Hilfe.',
      ],
    },
  },
  /** A passkey was removed, by the person or by the administrator. */
  'passkey-removed': {
    en: {
      subject: 'A passkey was removed from your {app} board',
      lines: [
        'A passkey was removed from the {app} board @{handle} just now. You sign in with your password, or with another passkey.',
        'If that wasn\'t you, someone is signed in to your board: choose "Forgot your password?" on the sign-in page at once. A new password signs out every session and removes every passkey and every sign-in with another service from the board. Or ask the person who runs {app} for help.',
      ],
    },
    de: {
      subject: 'Von deinem Board bei {app} wurde ein Passkey entfernt',
      lines: [
        'Vom Board @{handle} bei {app} wurde gerade ein Passkey entfernt. Du meldest dich mit deinem Passwort an, oder mit einem anderen Passkey.',
        'Warst du das nicht, dann ist jemand bei deinem Board angemeldet: Wähle sofort auf der Anmeldeseite „Passwort vergessen?“. Ein neues Passwort meldet alle Sitzungen ab und entfernt alle Passkeys und alle Anmeldungen über andere Dienste vom Board. Oder bitte die Person, die {app} betreibt, um Hilfe.',
      ],
    },
  },
  /** The administrator removed every passkey of the account (`hub admin remove-passkeys`). */
  'passkeys-removed-admin': {
    en: {
      subject: 'The passkeys of your {app} board were removed',
      lines: [
        'The person who runs {app} removed the passkeys of the board @{handle} just now. You sign in with your password; add a passkey again in Settings, Passkeys, if you want one.',
        "If you didn't ask for this, ask the person who runs {app} why.",
      ],
    },
    de: {
      subject: 'Die Passkeys deines Boards bei {app} wurden entfernt',
      lines: [
        'Die Person, die {app} betreibt, hat gerade die Passkeys des Boards @{handle} entfernt. Du meldest dich mit deinem Passwort an; füge unter Einstellungen, Passkeys, wieder einen hinzu, wenn du einen möchtest.',
        'Hast du nicht darum gebeten, dann frag die Person, die {app} betreibt, warum.',
      ],
    },
  },
  /** After a new password was set with a code, when it removed sign-ins through other services. */
  'password-changed-identities': {
    en: {
      subject: 'Your {app} password was changed',
      lines: [
        "The password of the {app} board @{handle} was changed just now, with a code sent to this address. If that wasn't you, ask the person who runs {app} for help at once.",
        'Its sign-ins with other services were removed with it, as with every new password. Add them again in Settings if you want them.',
      ],
    },
    de: {
      subject: 'Dein Passwort für {app} wurde geändert',
      lines: [
        'Das Passwort des Boards @{handle} bei {app} wurde gerade geändert, mit einem Code an diese Adresse. Warst du das nicht, dann bitte sofort die Person, die {app} betreibt, um Hilfe.',
        'Seine Anmeldungen über andere Dienste wurden dabei entfernt, wie bei jedem neuen Passwort. Füge sie unter Einstellungen wieder hinzu, wenn du sie möchtest.',
      ],
    },
  },
  /** After a new password was set with a code, when it removed passkeys and sign-ins through other services. */
  'password-changed-passkeys-identities': {
    en: {
      subject: 'Your {app} password was changed',
      lines: [
        "The password of the {app} board @{handle} was changed just now, with a code sent to this address. If that wasn't you, ask the person who runs {app} for help at once.",
        'Its passkeys and its sign-ins with other services were removed with it, as with every new password. Add them again in Settings if you want them.',
      ],
    },
    de: {
      subject: 'Dein Passwort für {app} wurde geändert',
      lines: [
        'Das Passwort des Boards @{handle} bei {app} wurde gerade geändert, mit einem Code an diese Adresse. Warst du das nicht, dann bitte sofort die Person, die {app} betreibt, um Hilfe.',
        'Seine Passkeys und seine Anmeldungen über andere Dienste wurden dabei entfernt, wie bei jedem neuen Passwort. Füge sie unter Einstellungen wieder hinzu, wenn du sie möchtest.',
      ],
    },
  },
  /** After a new password was set with the administrator's link, when it removed sign-ins through other services. */
  'identities-ended': {
    en: {
      subject: 'Your {app} password was set anew',
      lines: [
        'The password of the {app} board @{handle} was set anew just now, with a link from the person who runs {app}. Its sign-ins with other services were removed with it, as with every new password: add them again in Settings if you want them.',
        "If that wasn't you, ask the person who runs {app} for help at once.",
      ],
    },
    de: {
      subject: 'Dein Passwort für {app} wurde neu festgelegt',
      lines: [
        'Das Passwort des Boards @{handle} bei {app} wurde gerade neu festgelegt, mit einem Link von der Person, die {app} betreibt. Seine Anmeldungen über andere Dienste wurden dabei entfernt, wie bei jedem neuen Passwort: Füge sie unter Einstellungen wieder hinzu, wenn du sie möchtest.',
        'Warst du das nicht, dann bitte sofort die Person, die {app} betreibt, um Hilfe.',
      ],
    },
  },
  /** After a new password was set with the administrator's link, when it removed passkeys and sign-ins through other services. */
  'passkeys-identities-ended': {
    en: {
      subject: 'Your {app} password was set anew',
      lines: [
        'The password of the {app} board @{handle} was set anew just now, with a link from the person who runs {app}. Its passkeys and its sign-ins with other services were removed with it, as with every new password: add them again in Settings if you want them.',
        "If that wasn't you, ask the person who runs {app} for help at once.",
      ],
    },
    de: {
      subject: 'Dein Passwort für {app} wurde neu festgelegt',
      lines: [
        'Das Passwort des Boards @{handle} bei {app} wurde gerade neu festgelegt, mit einem Link von der Person, die {app} betreibt. Seine Passkeys und seine Anmeldungen über andere Dienste wurden dabei entfernt, wie bei jedem neuen Passwort: Füge sie unter Einstellungen wieder hinzu, wenn du sie möchtest.',
        'Warst du das nicht, dann bitte sofort die Person, die {app} betreibt, um Hilfe.',
      ],
    },
  },
  /**
   * A sign-in through an identity provider was added. {provider} is the provider's name as the
   * operator's OIDC_FILE writes it; nothing the person or the provider sent is in it.
   */
  'identity-added': {
    en: {
      subject: 'Sign-in with {provider} was added to your {app} board',
      lines: [
        'Sign-in with {provider} was added to the {app} board @{handle} just now. Whoever signs in to that {provider} account can sign in to the board without a password.',
        'If that wasn\'t you, someone knows your password: choose "Forgot your password?" on the sign-in page at once. A new password signs out every session and removes every passkey and every sign-in with another service from the board. Or ask the person who runs {app} for help.',
      ],
    },
    de: {
      subject: 'Zu deinem Board bei {app} wurde die Anmeldung mit {provider} hinzugefügt',
      lines: [
        'Zum Board @{handle} bei {app} wurde gerade die Anmeldung mit {provider} hinzugefügt. Wer bei diesem Konto von {provider} angemeldet ist, kann sich ohne Passwort beim Board anmelden.',
        'Warst du das nicht, dann kennt jemand dein Passwort: Wähle sofort auf der Anmeldeseite „Passwort vergessen?“. Ein neues Passwort meldet alle Sitzungen ab und entfernt alle Passkeys und alle Anmeldungen über andere Dienste vom Board. Oder bitte die Person, die {app} betreibt, um Hilfe.',
      ],
    },
  },
  /** A sign-in through an identity provider was removed. */
  'identity-removed': {
    en: {
      subject: 'Sign-in with {provider} was removed from your {app} board',
      lines: [
        'Sign-in with {provider} was removed from the {app} board @{handle} just now. You sign in with your password, or another way you added.',
        'If that wasn\'t you, someone is signed in to your board: choose "Forgot your password?" on the sign-in page at once. A new password signs out every session and removes every passkey and every sign-in with another service from the board. Or ask the person who runs {app} for help.',
      ],
    },
    de: {
      subject: 'Von deinem Board bei {app} wurde die Anmeldung mit {provider} entfernt',
      lines: [
        'Vom Board @{handle} bei {app} wurde gerade die Anmeldung mit {provider} entfernt. Du meldest dich mit deinem Passwort an, oder auf einem anderen Weg, den du hinzugefügt hast.',
        'Warst du das nicht, dann ist jemand bei deinem Board angemeldet: Wähle sofort auf der Anmeldeseite „Passwort vergessen?“. Ein neues Passwort meldet alle Sitzungen ab und entfernt alle Passkeys und alle Anmeldungen über andere Dienste vom Board. Oder bitte die Person, die {app} betreibt, um Hilfe.',
      ],
    },
  },
  /** To the earlier address, after a change. */
  'address-changed': {
    en: {
      subject: 'Your {app} sign-in address was changed',
      lines: ["The e-mail address of the {app} board @{handle} was changed to {masked}. If you did this, there is nothing to do. If you didn't, ask the person who runs {app} for help at once."],
    },
    de: {
      subject: 'Deine Anmeldeadresse bei {app} wurde geändert',
      lines: ['Die E-Mail-Adresse des Boards @{handle} bei {app} wurde in {masked} geändert. Wenn du das warst, musst du nichts tun. Wenn nicht, bitte sofort die Person, die {app} betreibt, um Hilfe.'],
    },
  },
  /** A workspace that was late or failed is there after all. */
  'workspace-ready': {
    en: {
      subject: 'Your {app} board is ready',
      lines: ['Your workspace on {app} is ready now. Sign in at {origin} to connect your AI and start.'],
    },
    de: {
      subject: 'Dein Board bei {app} ist bereit',
      lines: ['Dein Arbeitsbereich bei {app} ist jetzt bereit. Melde dich unter {origin} an, um deine KI zu verbinden und loszulegen.'],
    },
  },
} as const satisfies Record<string, Record<Language, MailText>>;

export type NoticeKind = keyof typeof NOTICE_MAILS;

/**
 * The notice after a new password, which removes the account's passkeys and identities: `code` when
 * it was set with a code sent to the account's address (always told), `link` when with the
 * administrator's link (told only when it removed something).
 */
export function passwordNotice(by: 'code' | 'link', removed: { passkeys: number; identities: number }): NoticeKind | null {
  const passkeys = removed.passkeys > 0;
  const identities = removed.identities > 0;
  if (by === 'code') return passkeys && identities ? 'password-changed-passkeys-identities' : passkeys ? 'password-changed-passkeys' : identities ? 'password-changed-identities' : 'password-changed';
  return passkeys && identities ? 'passkeys-identities-ended' : passkeys ? 'passkeys-ended' : identities ? 'identities-ended' : null;
}

/** English only: to ADMIN_MAIL and from `mail-test`. */
export const ADMIN_MAILS = {
  'workspace-failed': {
    subject: '{app}: the workspace of @{handle} could not be made',
    lines: ['{jobCode}', '{jobMessage}', 'Try again in Settings, New accounts, or on the server with provision {handle}.'],
  },
  'workspace-wake-failed': {
    subject: '{app}: the workspace of @{handle} could not be woken',
    lines: ['{jobCode}', '{jobMessage}', 'The person was told and can try again; on the server, hub admin workspaces and board-provisioner status say more.'],
  },
  /** The hub started under another address than before, with passkeys on. */
  'passkeys-address': {
    subject: '{app}: passkeys made for {old} no longer work',
    lines: [
      'The hub started under {new} (PUBLIC_ORIGIN); before, it ran under {old}. A passkey belongs to the address it was made for: {passkeys} passkeys of {accounts} accounts were made for another address and no longer sign in.',
      'Their people sign in with their password, are told why on the page, and can add new passkeys. Nothing has to be done; hub admin passkeys lists them.',
    ],
  },
  /** The workspace of a deleted account waits for the administrator. */
  'workspace-removal': {
    subject: '{app}: remove the workspace of the deleted account @{handle}',
    lines: [
      'The account @{handle} was deleted. The provisioner did not remove its workspace ({reason}), so it waits for you: its person was told that its files are removed within 7 days, by {until}.',
      'On the server: {command}',
      'Then choose "Removed" under "Workspaces to remove" in Settings, New accounts.',
    ],
  },
  test: {
    subject: '{app}: a test mail',
    lines: ["This is a test mail from {app}'s hub, sent with the admin command mail-test. It reached you, so the hub's mail works."],
  },
} as const satisfies Record<string, MailText>;

const PLACE = /\{([a-zA-Z]+)\}/g;

/** `template` with its values in their places; a place without a value stays as it is. */
function fill(template: string, values: Record<string, string>): string {
  return template.replace(PLACE, (whole, name: string) => values[name] ?? whole);
}

/** The text of a mail as it is sent: its paragraphs, an empty line between each, and the footer. */
function assemble(paragraphs: readonly string[], language: Language, values: Record<string, string>): string {
  return [...paragraphs, FOOTER[language]].map((p) => fill(p, values)).join('\n\n') + '\n';
}

/** `1234 5678`: how a code is written in a mail and on the page. */
function spacedCode(code: string): string {
  return `${code.slice(0, 4)} ${code.slice(4)}`;
}

/** The code mail of a purpose. */
export function codeMail(language: Language, purpose: 'signup' | 'reset' | 'address', values: { app: string; code: string }): { subject: string; text: string } {
  const words = CODE_MAIL[language];
  const shown = spacedCode(values.code);
  const all = { app: values.app, code: shown };
  const ignore = purpose === 'reset' ? `${words.ignore} ${words.resetKept}` : words.ignore;
  return {
    subject: fill(words.subject, all),
    text: assemble([`${words.hello}\n\n${words.purpose[purpose]}`, `    ${shown}`, words.enter, ignore, words.never], language, all),
  };
}

/** One of the notices to a person. */
export function noticeMail(kind: NoticeKind, language: Language, values: Record<string, string>): { subject: string; text: string } {
  const mail: MailText = NOTICE_MAILS[kind][language];
  return { subject: fill(mail.subject, values), text: assemble(mail.lines, language, values) };
}

/** A report to the administrators, or the test mail, in English. */
export function adminMail(kind: keyof typeof ADMIN_MAILS, values: Record<string, string>): { subject: string; text: string } {
  const mail: MailText = ADMIN_MAILS[kind];
  // A report's code or message may be empty: its paragraph is left out.
  const lines = mail.lines.filter((line) => fill(line, values).trim() !== '');
  return { subject: fill(mail.subject, values), text: assemble(lines, 'en', values) };
}

/**
 * The one mail after an account was deleted, in its person's language. The
 * first sentence for every account; one more for a workspace the server made (`managed`, with the days
 * it is kept) or one of the person's own (`own`). An account the administrator deleted is told
 * who did it instead of "as you asked".
 */
const DELETED_MAIL: Record<Language, { subject: string; asked: string; admin: string; managed: string; own: string }> = {
  en: {
    subject: 'Your {app} account was deleted',
    asked: 'Your {app} account @{handle} and everything in it was deleted, as you asked.',
    admin: 'Your {app} account @{handle} and everything in it was deleted by the person who runs {app}.',
    managed: 'The files of your workspace are removed from the server within {days} days.',
    own: 'Your own workspace is disconnected. Its files are on your computer and stay there until you delete them.',
  },
  de: {
    subject: 'Dein Konto bei {app} wurde gelöscht',
    asked: 'Dein Konto @{handle} bei {app} und alles darin wurde gelöscht, wie du es wolltest.',
    admin: 'Dein Konto @{handle} bei {app} und alles darin wurde von der Person gelöscht, die {app} betreibt.',
    managed: 'Die Dateien deines Arbeitsbereichs werden innerhalb von {days} Tagen vom Server entfernt.',
    own: 'Dein eigener Arbeitsbereich ist getrennt. Seine Dateien sind auf deinem Computer und bleiben dort, bis du sie löschst.',
  },
};

export function accountDeletedMail(
  language: Language,
  values: { app: string; handle: string; by: 'person' | 'admin'; workspace: 'managed' | 'own' | 'none'; days: string },
): { subject: string; text: string } {
  const words = DELETED_MAIL[language];
  const lines = [values.by === 'admin' ? words.admin : words.asked, ...(values.workspace === 'none' ? [] : [words[values.workspace]])];
  return { subject: fill(words.subject, values), text: assemble(lines, language, values) };
}

/**
 * A mail that tells the account something (a routine's result, or what
 * its assistant sends). Its subject names the routine, or the assistant; its text is the text as it
 * is, which no place of `fill` ever reads; and its last paragraph says why it came and how to stop it.
 */
const TOLD_MAIL: Record<Language, { subject: string; subjectAbout: string; why: string }> = {
  en: {
    subject: '{app}: from your assistant',
    subjectAbout: '{app}: {about}',
    why: 'Sent by your {app} board, because you switched mail on in Settings, Messages outside the board. You switch it off there. This address doesn\'t receive replies.',
  },
  de: {
    subject: '{app}: von deinem Assistenten',
    subjectAbout: '{app}: {about}',
    why: 'Gesendet von deinem {app}-Board, weil du unter Einstellungen, Nachrichten außerhalb des Boards, Mail eingeschaltet hast. Dort schaltest du es auch aus. An diese Adresse kannst du nicht antworten.',
  },
};

export function toldMail(language: Language, values: { app: string; about: string | null; text: string }): { subject: string; text: string } {
  const words = TOLD_MAIL[language];
  // A title is one line: whatever would break the header is a space.
  const about = values.about?.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim() || null;
  return {
    subject: about ? fill(words.subjectAbout, { app: values.app, about }) : fill(words.subject, { app: values.app }),
    text: `${values.text.trim()}\n\n-- \n${fill(words.why, { app: values.app })}\n`,
  };
}
