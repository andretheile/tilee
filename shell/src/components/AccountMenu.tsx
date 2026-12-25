// The account of the person signed in: the bar's one menu, and of the settings how much the account's
// data takes, Sign out and the Time zone. Signing in is in Account.tsx.

import { useCallback, useEffect, useRef, useState } from 'react';
import { personAddress, type AccountUser, type StorageResponse } from '../shared/index.ts';
import { useAction } from '../action.ts';
import { browserTimeZone, type BoardClient } from '../client.ts';
import { navigate } from '../hooks.ts';
import { formatDate, formatFixed, formatNumber, t, tx } from '../i18n/index.ts';
import { FormError, messageFor } from './Account.tsx';
import { MenuPopover, type MoreEntry } from './Chrome.tsx';
import { HELP_PATH } from './Foot.tsx';
import { ClockIcon, HelpIcon, MoreIcon, PlayIcon, SettingsIcon, SignOutIcon, SpinnerIcon, SwitchIcon } from './icons.tsx';
import { initials } from './people.ts';

// --- the bar's menu --------------------------------------------------------------------------

/** Ends the session in this browser and leaves for the sign-in page. */
async function signOutHere(client: BoardClient): Promise<void> {
  try {
    await client.signOut();
  } finally {
    navigate('/', { replace: true });
  }
}

interface AccountMenuProps {
  /** The person signed in; null on a board without accounts, whose bar has a "…" button with the same menu. */
  user: string | null;
  me: AccountUser | null;
  /** This server's name, for the account's full address; null until the hub has said it. */
  serverName?: string | null;
  client: BoardClient;
  /** What belongs to the page the bar is on (Arrange, a folder's Rename…), first. */
  page?: readonly MoreEntry[];
  /** Opens the settings window. */
  onSettings?: () => void;
  /** Shows the First steps card on the board; only on the person's own board. */
  onFirstSteps?: () => void;
  /** While the session acts for a page account: the person signed in. */
  actor?: AccountUser | null;
}

/**
 * The bar's one menu, behind the person's initials (or, on a board without accounts, a "…"): what
 * belongs to the page, then the help, then the person, in groups with a hairline between them.
 * Arrow up and down, Home and End move through the entries; Escape gives the focus back to the button.
 */
export function AccountMenu({ user, me, serverName = null, client, page = [], onSettings, onFirstSteps, actor = null }: AccountMenuProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const closeAndReturn = useCallback(() => {
    setOpen(false);
    button.current?.focus();
  }, []);
  const name = user === null ? null : (me?.name ?? user);
  const help: MoreEntry = { key: 'help', label: t('Help'), icon: <HelpIcon size={14} />, href: HELP_PATH };
  const steps: MoreEntry[] = onFirstSteps && !actor ? [{ key: 'first-steps', label: t('First steps'), icon: <PlayIcon size={14} />, onSelect: onFirstSteps }] : [];
  const person: MoreEntry[] =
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
                    void client.actAs(null).catch(() => setBusy(false));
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
              void signOutHere(client).catch(() => undefined).finally(() => setBusy(false));
            },
          },
        ];
  const groups = [page, [help, ...steps], person].filter((group) => group.length > 0);
  const label = name === null ? t('More') : actor ? t('Account: {name}, a page account (you are {actor})', { name, actor: actor.name }) : t('Account: {name}', { name });
  return (
    <div className="account">
      <button
        ref={button}
        type="button"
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
  groups: readonly (readonly MoreEntry[])[];
  onClose: () => void;
  onEscape: () => void;
}

/** A whole number as Math.round writes it, in the page's digits: no grouping. */
function whole(value: number): string {
  return formatNumber(Math.round(value), { useGrouping: false });
}

/** "3.2 MB", "180 MB" ("3,2 MB" in German): how much widget data takes, for one line of the settings. */
function megabytes(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return `${mb < 10 ? formatFixed(mb, 1) : whole(mb)} MB`;
}

/** "48 KB", "640 MB", "1.2 GB", "8 GB": the file space, the database and its tables. */
export function sizeText(bytes: number): string {
  if (bytes < 1024 * 1024) return `${whole(Math.max(bytes > 0 ? 1 : 0, Math.round(bytes / 1024)))} KB`;
  const gb = bytes / 1024 ** 3;
  if (gb < 1) return megabytes(bytes);
  return `${gb < 10 && !Number.isInteger(gb) ? formatFixed(gb, 1) : whole(gb)} GB`;
}

/** How much of its limits the account's data takes, read once while `active`; null until known. */
export function useStorage(client: BoardClient, active = true): StorageResponse | null {
  const [storage, setStorage] = useState<StorageResponse | null>(null);
  useEffect(() => {
    if (!active) return;
    let current = true;
    void client.storage().then((answer) => current && setStorage(answer));
    return () => {
      current = false;
    };
  }, [client, active]);
  return storage;
}

/** From this share of its limit, a storage line shows in the settings' list. */
const NEAR_LIMIT = 0.8;

/**
 * The lines of how much the tiles' data and the workspace take, under the settings' Data: each only
 * near its limit or over it; the Database entry shows the workspace's in full.
 */
export function StorageNote({ storage }: { storage: StorageResponse }) {
  const data = storage.used >= storage.limit * NEAR_LIMIT;
  const space = storage.workspace;
  const workspace = space !== null && (space.over || space.files + space.database >= space.limit * NEAR_LIMIT);
  if (!data && !workspace) return null;
  return (
    <div className="settings-storage">
      {data && (
        <p className="menu-storage" data-testid="storage" title={t('The data your tiles keep on this server, of what it keeps for you')}>
          {t('Tile data: {used} of {limit}', { used: megabytes(storage.used), limit: megabytes(storage.limit) })}
        </p>
      )}
      {workspace && storage.workspace && (
        <p className="menu-storage" data-testid="workspace-usage" data-over={storage.workspace.over ? '' : undefined} title={t("Your workspace's files and database together, of its allowance")}>
          {storage.workspace.databasePresent === false
            ? t('Files: {used} of {limit} (no database yet)', { used: sizeText(storage.workspace.files), limit: sizeText(storage.workspace.limit) })
            : t('Files and database: {used} of {limit}', { used: sizeText(storage.workspace.files + storage.workspace.database), limit: sizeText(storage.workspace.limit) })}
        </p>
      )}
    </div>
  );
}

function AccountPopover({ ref, name, user, serverName, actor, groups, onClose, onEscape }: PopoverProps) {
  return (
    <MenuPopover ref={ref} label={name === null ? t('More') : t('Account')} className="account-menu" toggle=".account > button" groups={groups} onClose={onClose} onEscape={onEscape}>
      {name !== null && (
        <div className="menu-head">
          <p className="menu-name">{name}</p>
          <p className="menu-handle">{actor ? t('@{handle} · page account', { handle: user ?? '' }) : `@${user}`}</p>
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

// --- the time zone ---------------------------------------------------

/** "Europe/Berlin" reads as "Berlin", beside the entry in the settings; the full name is in the entry. */
export function zoneLabel(timezone: string): string {
  return (timezone.split('/').at(-1) ?? timezone).replace(/_/g, ' ');
}

function timeZones(current: string | null): string[] {
  let zones: string[];
  try {
    zones = Intl.supportedValuesOf('timeZone');
  } catch {
    zones = [];
  }
  const all = new Set(['UTC', ...zones]);
  if (current) all.add(current);
  const device = browserTimeZone();
  if (device) all.add(device);
  return [...all].sort((a, b) => (a === 'UTC' ? -1 : b === 'UTC' ? 1 : a.localeCompare(b)));
}

function clockIn(timezone: string): string {
  try {
    return formatDate(new Date(), { timeZone: timezone, weekday: 'short', hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

/** The settings' Sign out: the same act as the account menu's, where a search for "log out" finds it. */
export function SignOutPanel({ client }: { client: BoardClient }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="settings-body">
      <div className="settings-actions">
        <button
          type="button"
          className="button button-primary"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void signOutHere(client).catch(() => undefined).finally(() => setBusy(false));
          }}
        >
          {busy && <SpinnerIcon size={13} />}
          {t('Sign out')}
        </button>
      </div>
    </div>
  );
}

/** The settings' Time zone: the account's, which routines that run at a time of day keep. */
export function TimezonePanel({ timezone, client }: { timezone: string | null; client: BoardClient }) {
  const device = browserTimeZone();
  const [value, setValue] = useState(timezone ?? device ?? 'UTC');
  const { error, run } = useAction(messageFor);
  const [saved, setSaved] = useState(false);
  const zones = timeZones(timezone);

  /** The zone the server has, and the one chosen last: with the arrow keys one follows the other while the first is being saved. */
  const kept = useRef(timezone);
  const wanted = useRef(timezone);
  const choose = (zone: string) => {
    wanted.current = zone;
    setValue(zone);
    setSaved(false);
    void run(async () => {
      try {
        while (wanted.current !== null && wanted.current !== kept.current) {
          const next = wanted.current;
          await client.setTimezone(next);
          kept.current = next;
        }
        setSaved(true);
      } catch (failure) {
        wanted.current = kept.current;
        if (kept.current !== null) setValue(kept.current);
        throw failure;
      }
    });
  };

  return (
    <div className="settings-body timezone-panel">
      <label className="field">
        <span className="field-label">{t('Time zone')}</span>
        <select
          className="input"
          value={value}
          onChange={(event) => choose(event.target.value)}
        >
          {zones.map((zone) => (
            <option key={zone} value={zone}>
              {zone.replace(/_/g, ' ')}
            </option>
          ))}
        </select>
        <span className="field-hint">{t('It is {time} there now.', { time: clockIn(value) })}</span>
      </label>
      {device && device !== value && (
        <button
          type="button"
          className="button button-small timezone-device"
          onClick={() => choose(device)}
        >
          <ClockIcon size={12} />
          {t("Use this device's: {zone}", { zone: device.replace(/_/g, ' ') })}
        </button>
      )}
      <FormError message={error} />
      <p className="field-hint" role="status">
        {saved ? t('Saved.') : ''}
      </p>
    </div>
  );
}
