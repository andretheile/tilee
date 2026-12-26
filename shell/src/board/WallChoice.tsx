import { useState } from 'react';
import { WithHint } from '../components/Hint.tsx';
import { SwitchRow } from '../components/SwitchRow.tsx';
import { screenHint } from '../components/Wall.tsx';
import { t } from '../i18n/index.ts';
import { canStayAwake, chooseWall, keepNight, readNight, type Night } from '../wall.ts';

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
            {t('For a tablet on the wall: only the tiles, all day. To leave it, press the screen, then the button that shows in the corner. Kept in this browser.')}{' '}
            <a href="/help/wall">{t('How to set it up')}</a>
          </>
        }
      >
        <h3 className="settings-heading">{t('Wall mode')}</h3>
      </WithHint>
      <SwitchRow
        label={t('Black at night')}
        hint={t('A touch shows the board for a minute. The page can only turn black: the light behind the screen stays on.')}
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
        {t('Start the wall mode')}
      </button>
    </section>
  );
}
