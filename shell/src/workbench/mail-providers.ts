// The mail providers that the form of a mailbox offers.

import { t } from '../i18n/index.ts';

/**
 * A provider's preset: the server it fills, where its app password is made, if it needs one, and the
 * step the person takes in their mailbox's own settings before the server takes a sign-in, if any.
 */
export interface Provider {
  id: string;
  label: string;
  server: string | null;
  appPassword?: () => { text: string; link: string };
  first?: () => string;
}

// The providers' names are the same in every language.
export const PROVIDERS: readonly Provider[] = [
  {
    id: 'gmail',
    // i18n-ignore
    label: 'Gmail',
    server: 'imap.gmail.com',
    appPassword: () => ({ text: t('Gmail takes an app password here, not your Google password. Make one in your Google account (it needs 2-Step Verification):'), link: 'https://myaccount.google.com/apppasswords' }),
  },
  { id: 'gmx', label: 'GMX', server: 'imap.gmx.net', first: () => t('GMX: first switch on IMAP access in the settings of your GMX mailbox.') },
  { id: 'webde', label: 'web.de', server: 'imap.web.de', first: () => t('web.de: first switch on IMAP access in the settings of your web.de mailbox.') },
  {
    id: 'tonline',
    label: 'T-Online',
    server: 'secureimap.t-online.de',
    first: () => t('T-Online: first switch on IMAP access in the settings of your T-Online mailbox and make a separate mail password there; that is the password to enter here.'),
  },
  {
    id: 'icloud',
    label: 'iCloud',
    server: 'imap.mail.me.com',
    appPassword: () => ({ text: t('iCloud takes an app-specific password here, not your Apple Account password. Make one at your Apple Account, under Sign-In and Security:'), link: 'https://account.apple.com' }),
  },
  // i18n-ignore
  { id: 'posteo', label: 'Posteo', server: 'posteo.de' },
  { id: 'mailboxorg', label: 'mailbox.org', server: 'imap.mailbox.org' },
  { id: 'other', label: '', server: null },
];
