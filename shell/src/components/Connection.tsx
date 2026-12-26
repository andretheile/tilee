// What every page says of its connection to the hub, the board's and those for visitors: that it is
// lost or comes back, that the server does not answer, and that the hub serves a newer page than this one.

import { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../i18n/index.ts';
import { pageOutdated, subscribePageBuild } from '../page-build.ts';
import { hubDown, subscribeReach } from '../reach.ts';
import { askSigninOptionsOnce, knownSigninOptions, subscribeSigninOptions } from '../signin-options.ts';
import { ReloadIcon, SpinnerIcon } from './icons.tsx';

/** How a page's live stream from the hub stands. */
export type Connection = 'connecting' | 'live' | 'reconnecting' | 'offline';

/** The connection's name in the header, and what it means. */
function connectionText(connection: Connection): { label: string; title: string } {
  switch (connection) {
    case 'connecting':
      return { label: t('Connecting'), title: t('Connecting to the server') };
    case 'live':
      return { label: t('Live'), title: t('Connected: changes appear as they happen') };
    case 'reconnecting':
      return { label: t('Reconnecting'), title: t('Lost the connection to the server; trying again') };
    case 'offline':
      return { label: t('Offline'), title: t('Not connected to the server; retrying shortly') };
  }
}

/**
 * The connection, said only while it is not live. The element stays while it is, hidden, so that a
 * screen reader hears it when it changes (a status region has to be there before its words change).
 */
export function ConnectionIndicator({ connection }: { connection: Connection }) {
  const text = connectionText(connection);
  return (
    <span className="conn" data-connection={connection} title={text.title} role="status" hidden={connection === 'live'}>
      <span className="conn-dot" aria-hidden="true" />
      <span className="conn-label">{text.label}</span>
    </span>
  );
}

/**
 * While the hub does not answer (it is being replaced, or the network is gone): one calm line at
 * the top of every page, which goes by itself once the hub answers again (reach.ts).
 */
export function ReachBanner() {
  const down = useSyncExternalStore(subscribeReach, hubDown);
  if (!down) return null;
  return (
    <div className="reach-banner" role="status" aria-live="polite">
      <SpinnerIcon size={13} />
      <span>{t('The server is not reachable right now. Waiting for it to come back…')}</span>
    </div>
  );
}

/** The words of the notice that the page is older than the one the hub serves, with the app's name. */
function outdatedSentence(app: string): string {
  return t('{app} was updated. Reload this page to go on with the new version.', { app });
}

function OutdatedNotice({ app, className }: { app: string; className: string }) {
  return (
    <div className={className} role="status" aria-live="polite" data-testid="page-outdated">
      <span>{outdatedSentence(app)}</span>
      <button type="button" className="button button-small" onClick={() => window.location.reload()}>
        <ReloadIcon size={12} />
        {t('Reload')}
      </button>
    </div>
  );
}

/**
 * Once the hub serves another build of the page than this one (page-build.ts): one line at the foot
 * of every page, which stays until the page is loaded again. A modal dialog makes the rest of the
 * page unreachable, so every open one shows the same line at its top as well.
 */
export function PageBuildNotice() {
  const outdated = useSyncExternalStore(subscribePageBuild, pageOutdated);
  // The app's name, from what the hub tells every page about itself; asked only for this notice.
  const app = useSyncExternalStore(subscribeSigninOptions, knownSigninOptions)?.appName ?? '';
  useEffect(() => {
    if (outdated) askSigninOptionsOnce();
  }, [outdated]);
  const dialogs = useOpenDialogs(outdated);
  if (!outdated || !app) return null;
  return (
    <>
      <OutdatedNotice app={app} className="outdated-banner" />
      {dialogs.map(({ dialog, holder }) => (
        <DialogPortal key={dialogKey(dialog)} holder={holder} app={app} />
      ))}
    </>
  );
}

function DialogPortal({ holder, app }: { holder: HTMLElement; app: string }) {
  return createPortal(<OutdatedNotice app={app} className="outdated-dialog" />, holder);
}

const dialogKeys = new WeakMap<HTMLDialogElement, number>();
let lastDialogKey = 0;
function dialogKey(dialog: HTMLDialogElement): number {
  let key = dialogKeys.get(dialog);
  if (key === undefined) dialogKeys.set(dialog, (key = ++lastDialogKey));
  return key;
}

/**
 * The modal dialogs open now, each with an element of its own at its start for the notice; watched
 * only while `active`. The elements are the page's, not React's: React leaves alone what it did not
 * make in a dialog, and each goes when its dialog closes.
 */
function useOpenDialogs(active: boolean): { dialog: HTMLDialogElement; holder: HTMLElement }[] {
  const [open, setOpen] = useState<{ dialog: HTMLDialogElement; holder: HTMLElement }[]>([]);
  useEffect(() => {
    if (!active) return;
    const holders = new Map<HTMLDialogElement, HTMLElement>();
    const look = () => {
      const modal = [...document.querySelectorAll('dialog')].filter((dialog) => dialog.matches(':modal'));
      let changed = false;
      for (const [dialog, holder] of holders) {
        if (modal.includes(dialog)) continue;
        holder.remove();
        holders.delete(dialog);
        changed = true;
      }
      for (const dialog of modal) {
        if (holders.has(dialog)) continue;
        const holder = document.createElement('div');
        holder.className = 'outdated-dialog-holder';
        dialog.prepend(holder);
        holders.set(dialog, holder);
        changed = true;
      }
      if (changed) setOpen([...holders].map(([dialog, holder]) => ({ dialog, holder })));
    };
    look();
    const observer = new MutationObserver(look);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
    return () => {
      observer.disconnect();
      for (const holder of holders.values()) holder.remove();
      setOpen([]);
    };
  }, [active]);
  return open;
}
