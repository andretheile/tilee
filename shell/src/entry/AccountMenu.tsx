// The bar's one menu, behind the person's initials.

import { useCallback, useRef, useState } from 'react';
import { ChatIcon, HelpIcon, MoreIcon, PlayIcon, SettingsIcon, SignOutIcon, SwitchIcon } from '../parts/icons.tsx';
import { initials } from '../parts/people.ts';
import { t, tx } from '../i18n/index.ts';
import { HELP_PATH } from '../parts/Foot.tsx';
import { MenuPopover, type MenuEntry } from '../parts/MenuPopover.tsx';
import type { AccountUser } from '../server/index.ts';
import { personAddress } from '../shared/index.ts';
import { useAccount } from './account.ts';
import { actAs, signOut } from './session.ts';
import { PLAIN_CHAT } from './TwoLinks.tsx';

interface AccountMenuProps {
  /** The person signed in; null on a board without accounts, whose bar has a "…" button with the same menu. */
  user: string | null;
  /** What belongs to the page the bar is on (Arrange, a folder's Rename…), first. */
  page?: readonly MenuEntry[];
  /** Opens the settings window. */
  onSettings?: () => void;
  /** Shows the First steps card on the board; only on the person's own board. */
  onFirstSteps?: () => void;
}

/**
 * The bar's one menu, behind the person's initials (or, on a board without accounts, a "…"): what
 * belongs to the page, then the help, then the person, in groups with a hairline between them.
 * Arrow up and down, Home and End move through the entries; Escape gives the focus back to the button.
 */
export function AccountMenu({ user, page = [], onSettings, onFirstSteps }: AccountMenuProps) {
  const me = useAccount();
  // This server's name, for the account's full address; null until the hub has said it.
  const serverName = me?.server ?? null;
  // While the session acts for a page account: the person signed in.
  const actor = me?.actor ?? null;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const closeAndReturn = useCallback(() => {
    setOpen(false);
    button.current?.focus();
  }, []);
  const name = user === null ? null : (me?.user.name ?? user);
  const help: MenuEntry = { key: 'help', label: t('Help'), icon: <HelpIcon size={14} />, href: HELP_PATH };
  const steps: MenuEntry[] = onFirstSteps && !actor ? [{ key: 'first-steps', label: t('First steps'), icon: <PlayIcon size={14} />, onSelect: onFirstSteps }] : [];
  // The person's own, also while they act for a page account.
  const chat: MenuEntry[] = me?.plainChat ? [{ key: 'plain-chat', label: t('Plain chat'), title: t('Just talk with the AI of this server, without your board.'), icon: <ChatIcon size={14} />, href: PLAIN_CHAT, external: true }] : [];
  const person: MenuEntry[] =
    user === null
      ? []
      : [
          ...(onSettings ? [{ key: 'settings', label: t('Settings'), icon: <SettingsIcon size={14} />, onSelect: onSettings }] : []),
          ...(actor
            ? [
                {
                  key: 'back',
                  label: t('Back to your own board'),
                  icon: <SwitchIcon size={14} />,
                  disabled: busy,
                  stays: true,
                  onSelect: () => {
                    setBusy(true);
                    void actAs(null).catch(() => setBusy(false));
                  },
                },
              ]
            : []),
          {
            key: 'sign-out',
            label: t('Sign out'),
            icon: <SignOutIcon size={14} />,
            disabled: busy,
            stays: true,
            onSelect: () => {
              setBusy(true);
              void signOut().catch(() => undefined).finally(() => setBusy(false));
            },
          },
        ];
  const groups = [page, chat, [help, ...steps], person].filter((group) => group.length > 0);
  const label = name === null ? t('More') : actor ? t('Account: {name}, a page account (you are {actor})', { name, actor: actor.name }) : t('Account: {name}', { name });
  return (
    <div className="account">
      <button
        ref={button}
        type="button"
        data-way-out={onSettings && ''}
        className={name === null ? 'button account-more' : 'account-button'}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={name ?? label}
        data-acting={actor ? '' : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        {name === null ? (
          <MoreIcon size={16} />
        ) : (
          <span className={actor ? 'avatar avatar-square' : 'avatar'} aria-hidden="true">
            {initials(name)}
          </span>
        )}
      </button>
      {open && <AccountPopover ref={ref} name={name} user={user} serverName={serverName} actor={actor} groups={groups} onClose={close} onEscape={closeAndReturn} />}
    </div>
  );
}

interface PopoverProps {
  ref: React.RefObject<HTMLDivElement | null>;
  /** The person's name and handle, in the menu's head; null on a board without accounts. */
  name: string | null;
  user: string | null;
  serverName: string | null;
  actor: AccountUser | null;
  groups: readonly (readonly MenuEntry[])[];
  onClose: () => void;
  onEscape: () => void;
}

function AccountPopover({ ref, name, user, serverName, actor, groups, onClose, onEscape }: PopoverProps) {
  return (
    <MenuPopover ref={ref} label={name === null ? t('More') : t('Account')} className="account-menu" toggle=".account > button" groups={groups} onClose={onClose} onEscape={onEscape}>
      {name !== null && (
        <div className="menu-head">
          <p className="menu-name">{name}</p>
          <p className="menu-handle">@{user}</p>
          {actor && <p className="menu-handle">{t('Page account')}</p>}
          {user !== null && serverName !== null && (
            <p className="menu-address" title={t('This account’s name on other servers. It is not an e-mail address.')}>
              {personAddress(user, serverName)}
            </p>
          )}
          {actor && <p className="menu-actor">{tx('You are {name} {handle}', { name: actor.name, handle: <span className="menu-actor-handle">@{actor.handle}</span> })}</p>}
        </div>
      )}
    </MenuPopover>
  );
}
