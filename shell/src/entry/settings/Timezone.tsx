// Settings, "Time zone": the account's, which routines that run at a time of day keep.

import { useRef, useState } from 'react';
import { useAction } from '../../action.ts';
import { ClockIcon } from '../../components/icons.tsx';
import { t } from '../../i18n/index.ts';
import { browserTimeZone, setTimezone, useAccount } from '../account.ts';
import { FormError, messageFor } from '../forms.tsx';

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

export function TimezonePanel() {
  const timezone = useAccount()?.timezone ?? null;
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
          await setTimezone(next);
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
