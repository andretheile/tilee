// Notifications on the person's devices, in Settings, Notifications. Their press here asks the browser, and the device
// joins the list; each stands there by its browser and system, the one in use as this one, and Remove ends it.

import { useState } from 'react';
import { useAction } from '../parts/action.ts';
import { SpinnerIcon, TrashIcon } from '../parts/icons.tsx';
import { SwitchRow } from '../parts/SwitchRow.tsx';
import { fullTime } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import { errorSentence, type DeviceChannel, type DeviceSwitches } from '../server/index.ts';
import { AsksSwitch, AssistantSwitch, Way } from './ChannelParts.tsx';
import { allowThisDevice, removeDevice, setDevices } from './channels.ts';
import { pushBlocked, PushRefused, pushSupport, thisDevice } from './this-device.ts';

/** Why this device was not allowed or changed, which the browser may have refused. */
function deviceError(failure: unknown): string {
  if (!(failure instanceof PushRefused)) return errorSentence(failure);
  return failure.reason === 'denied' ? t('Your browser blocks notifications for this page. Allow them in its settings, then try again.') : t('Setting it up didn’t work. Try again later.');
}

export function DevicePart({ device, perDay, account }: { device: DeviceChannel; perDay: number; account: string }) {
  const { busy, error, run } = useAction(deviceError);
  // Read again after each change here (allowing, removing).
  const [here, setHere] = useState<string | null>(() => thisDevice(account));
  const { devices } = device;
  const isHere = here !== null && devices.some((d) => d.id === here);
  const allow = () => void run(async () => setHere(await allowThisDevice(account, device.key)));
  const remove = (id: string) =>
    void run(async () => {
      await removeDevice(account, id);
      if (id === here) setHere(null);
    });
  const set = (to: DeviceSwitches) => void run(() => setDevices(to));
  return (
    <Way
      testId="device-channel"
      state={isHere ? 'here' : devices.length > 0 ? 'elsewhere' : 'none'}
      name={t('Notifications on this device')}
      hint={t('A notification shows the tile and its first line. It passes encrypted through the maker of your device or browser, at most {max} a day.', { max: perDay })}
      sent={devices.length > 0 ? device.sentToday : null}
      perDay={perDay}
      error={error}
    >
      {devices.length > 0 && (
        <ul className="secret-rows" data-testid="device-list">
          {devices.map((d) => (
            <li key={d.id} className="secret-row" data-testid="device" data-here={d.id === here ? 'true' : undefined}>
              <span className="secret-name" title={fullTime(d.since)}>
                {d.label || t('A browser')}
                {d.id === here && <span className="settings-value"> {t('This device')}</span>}
              </span>
              <button type="button" className="button button-small button-danger" disabled={busy !== null} aria-label={t('Remove {device}', { device: d.label || t('A browser') })} onClick={() => remove(d.id)}>
                <TrashIcon size={12} /> {t('Remove')}
              </button>
            </li>
          ))}
        </ul>
      )}
      {!isHere && <Allow isFull={devices.length >= device.max} max={device.max} busy={busy !== null} onAllow={allow} />}
      {devices.length > 0 && (
        <>
          <SwitchRow
            label={t('When I need to answer something')}
            hint={t('Sent when something in the bell is open for two minutes, such as a routine to allow.')}
            checked={device.waits}
            disabled={busy !== null}
            onChange={(waits) => set({ waits })}
          />
          <AsksSwitch on={device.asks} busy={busy !== null} hint={t('Press it to open the tile. You can answer there.')} onChange={(asks) => set({ asks })} />
          <AssistantSwitch on={device.assistant} busy={busy !== null} onChange={(assistant) => set({ assistant })} />
        </>
      )}
    </Way>
  );
}

/** Turns notifications on in this browser, or says why that cannot be. */
function Allow({ isFull, max, busy, onAllow }: { isFull: boolean; max: number; busy: boolean; onAllow: () => void }) {
  const support = pushSupport();
  if (support === 'ok' && !pushBlocked() && !isFull) {
    return (
      <button type="button" className="button" disabled={busy} onClick={onAllow}>
        {busy ? <SpinnerIcon size={14} /> : null} {t('Turn on')}
      </button>
    );
  }
  return (
    <p className="secret-meta">
      {support === 'home-screen'
        ? t('On iPhone and iPad, add this page to your home screen from the Share menu and open it from there.')
        : support === 'none'
          ? t('This browser can’t show notifications.')
          : pushBlocked()
            ? t('Your browser blocks notifications for this page. Allow them in its settings, then try again.')
            : t('You can’t add more than {max} devices. Remove one first.', { max })}
    </p>
  );
}
