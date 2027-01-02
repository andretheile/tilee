// What a tile's push address is wherever the page shows one: in its own dialog, and in the step of a tile's set-up that
// waits for something to be sent there. What a phone needs to send its health data stands beside the address.

import { useEffect, useRef, useState } from 'react';
import { useAction, type Action } from '../parts/action.ts';
import { copyText } from '../parts/copy.ts';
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
      ? t('“{title}” isn’t finished yet. You can create a push address when the builder is done.', { title })
      : errorSentence(failure),
  );

export const whoeverHasIt = (receives: WidgetReceives | undefined) =>
  receives
    ? t('Anyone who knows this address can change what the tile shows. People you share the tile with see that too.')
    : t('Anyone who knows this address can replace the tile’s data. People you share the tile with see that too.');

/** What somebody agrees to who makes an address for health data. It stands before the button: afterwards would be too late. */
export const AgreesToHealth = ({ receives }: { receives: WidgetReceives | undefined }) =>
  receives === 'apple-health' ? (
    <p className="share-hint" data-testid="health-consent">
      {t('Health data is specially protected. Yours goes to this server, and whoever runs it can read it. If your assistant reads it, it also goes to the provider of your AI. By pressing “Create address” you agree to that. You can revoke the address at any time.')}
    </p>
  ) : null;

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
      await copyText(url);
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
          <p>{t('The app Health Auto Export sends this iPhone’s health data here. Install it and then press the two other buttons. Each one opens the app with an export filled in. Only the paid version sends by itself.')}</p>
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
        <p>{t('Open your board on the iPhone that has the health data. You’ll find the next steps there.')}</p>
      )}
      <p className="share-hint">{t('The health data goes to this server. Whoever runs the server can read it. You choose on the iPhone which values are sent.')}</p>
    </>
  );
}
