import { useState } from 'react';
import { WithHint } from '../parts/Hint.tsx';
import { SwitchRow } from '../parts/SwitchRow.tsx';
import { t } from '../i18n/index.ts';
import { canStayAwake, chooseWall, keepNight, readNight, screenHint, type Night } from '../parts/wall.ts';

/**
 * The wall mode (wall.ts), in this browser only: when it is black, and the button that starts it. A
 * button, not a switch: on a wall there are no settings, and its way out is on the wall itself.
 */
export function WallChoice() {
  const [night, setNight] = useState(readNight);
  const change = (patch: Partial<Night>) => {
    const next = { ...night, ...patch };
    setNight(next);
    keepNight(next);
  };
  return (
    <section className="settings-section wall-choice" data-testid="wall-choice">
      <WithHint
        about={t('Wall mode')}
        hint={
          <>
            {t('For a tablet on the wall. It shows just your tiles, all day. To leave, tap the screen, then the button in the corner. This applies to this browser only.')}{' '}
            <a href="/help/wall">{t('How to set it up')}</a>
          </>
        }
      >
        <h3 className="settings-heading">{t('Wall mode')}</h3>
      </WithHint>
      <SwitchRow
        label={t('Black at night')}
        hint={t('Tap it to see the board for a minute. The screen turns black, but it doesn’t switch off.')}
        checked={night.on}
        onChange={(on) => change({ on })}
      />
      {night.on && (
        <div className="wall-times">
          {(['from', 'to'] as const).map((edge) => (
            <label key={edge} className="field">
              <span className="field-label">{edge === 'from' ? t('From#night') : t('To#night')}</span>
              <input className="input routine-time" type="time" step={60} required value={night[edge]} onChange={(event) => change({ [edge]: event.target.value })} />
            </label>
          ))}
        </div>
      )}
      {!canStayAwake && <p className="field-hint">{screenHint()}</p>}
      <button type="button" className="button" onClick={() => chooseWall(true)}>
        {t('Start wall mode')}
      </button>
    </section>
  );
}
