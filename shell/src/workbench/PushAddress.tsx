// What a tile's push address is wherever the page shows one: in its own dialog, and in the step of a tile's set-up that
// waits for something to be sent there. What a phone needs to send its health data stands beside the address.

import { useEffect, useRef, useState } from 'react';
import { useAction, type Action } from '../parts/action.ts';
import { CheckIcon, CopyIcon, ExternalIcon, PushIcon, SpinnerIcon } from '../parts/icons.tsx';
import { onIos } from '../parts/ios.ts';
import { t } from '../i18n/index.ts';
import { ask, errorSentence, HubError, kept, type WidgetReceives } from '../server/index.ts';

export const addresses = kept('GET /api/push-addresses');

/** Makes the tile's push address, in the place of one it had. */
export async function makeAddress(widget: string): Promise<void> {
  await ask('POST /api/widgets/{widget}/push-address', { widget });
  await addresses.load();
}

/** An action on the address of the tile of this title, which may not be published yet. */
export const useAddressAction = (title: string) =>
  useAction((failure) =>
    failure instanceof HubError && failure.code === 'not_published'
      ? t('“{title}” is not finished yet. You can make a push address when the builder has finished the tile.', { title })
      : errorSentence(failure),
  );

export const whoeverHasIt = (receives: WidgetReceives | undefined) =>
  receives
    ? t('Whoever has the address can send data to this tile’s script, and so change what the tile shows, also to the people you share it with.')
    : t('Whoever has the address can replace this tile’s data, also what the people you share it with see.');

/** The button that makes the first address of a tile. */
export function CreateAddress({ tile, act: { busy, run }, small }: { tile: string; act: Action; small?: boolean }) {
  return (
    <button type="button" className={small ? 'button button-small button-primary' : 'button button-primary'} disabled={busy !== null} onClick={() => void run(() => makeAddress(tile), 'create')}>
      {busy === 'create' ? <SpinnerIcon size={13} /> : <PushIcon size={13} />}
      {t('Create address')}
    </button>
  );
}

/** The address, to copy. */
export function AddressField({ url }: { url: string }) {
  const field = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      field.current?.select();
    }
  };
  return (
    <div className="share-link">
      <input ref={field} className="input" readOnly value={url} aria-label={t('Push address')} onFocus={(event) => event.currentTarget.select()} />
      <div className="share-link-actions">
        <button type="button" className="button" onClick={() => void copy()}>
          {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
          {copied ? t('Copied') : t('Copy')}
        </button>
      </div>
    </div>
  );
}

/** Health Auto Export, an app that is not ours: it reads Apple Health and sends it on. */
const HEALTH_APP = 'https://apps.apple.com/app/id1115567069';

/**
 * The link that opens the app with a new export to this address, filled in: each day's totals, every hour, on. The app sends
 * one kind of data with each export.
 */
function healthExport(url: string, name: string, datatype: 'healthmetrics' | 'workouts'): string {
  const says = { url, name, format: 'json', datatype, aggregatedata: 'true', interval: 'days', period: 'none', syncinterval: 'hours', syncquantity: '1', enabled: 'true' };
  return `com.HealthExport://automation?${Object.entries(says).map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&')}`;
}

/** How an iPhone comes to send its health data to this address. */
export function FromAppleHealth({ url, title }: { url: string; title: string }) {
  return (
    <>
      {onIos() ? (
        <>
          <p>{t('The app Health Auto Export sends the health data of this iPhone here. Install it, then press the two other buttons: each opens the app with one export filled in. To send by itself, the app needs its paid version.')}</p>
          <div className="first-step-actions">
            <a className="button button-small" href={HEALTH_APP} target="_blank" rel="noopener noreferrer">
              <ExternalIcon size={12} />
              {t('Get the app')}
            </a>
            <a className="button button-small" href={healthExport(url, `${title}: ${t('Health values')}`, 'healthmetrics')}>
              {t('Send health values')}
            </a>
            <a className="button button-small" href={healthExport(url, `${title}: ${t('Workouts')}`, 'workouts')}>
              {t('Send workouts')}
            </a>
          </div>
        </>
      ) : (
        <p>{t('Open your board on the iPhone that has the health data. This place shows there how the iPhone sends it.')}</p>
      )}
      <p className="share-hint">{t('Health data goes to this server and to this tile’s script; whoever runs the server can read it. You choose on the iPhone which values are sent.')}</p>
    </>
  );
}
