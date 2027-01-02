// The colours of the tiles, in a look that gives each tile one of its own: in the settings the mix, each of its seven
// colours, and which tile has which; and the small window that a tile's menu opens for its own.

import { useId, type CSSProperties } from 'react';
import { t } from '../i18n/index.ts';
import { Head, useModal } from '../parts/Dialog.tsx';
import { prefersDark } from '../parts/hooks.ts';
import { DEFAULT_THEME, painted, paintOf, STYLE_LOOKS, themeScheme, type ThemeFile } from '../shared/index.ts';
import { mixedAnew, mixOf, READY, READY_MIXES, readyMix, withColour, withMix, withoutPaint, withPaint, type PaintedPlace, type ReadyMix } from './mix.ts';
import { useChosenTheme, useTriedLook, type HasLook } from './theme.ts';
import { useDraftLook, type ChangeLook } from './use-draft.ts';

const MIX_NAMES: Record<ReadyMix, () => string> = {
  dove: () => t('Dove blue'),
  moss: () => t('Moss'),
  rose: () => t('Old rose'),
  linen: () => t('Linen'),
  stone: () => t('Stone'),
  bright: () => t('Bright'),
};

/** Whether the person's board has tiles with colours of their own, and not one that they only try. */
export function useTileColours(board: HasLook): boolean {
  const theme = useChosenTheme(board) ?? DEFAULT_THEME;
  return useTriedLook(board) === null && STYLE_LOOKS[theme.style].paints !== undefined;
}

interface PartProps {
  theme: ThemeFile;
  change: ChangeLook;
}

/** `places`: what stands on the board, in the order it is read, each folder with its tiles after it. */
export function TileColours({ theme, places, change }: PartProps & { places: readonly PaintedPlace[] }) {
  const chosen = readyMix(theme);
  return (
    <section className="settings-section tile-colours" data-testid="tile-colours">
      <h3 className="settings-heading">{t('Colours of the tiles')}</h3>
      <div className="mix-cards" role="radiogroup" aria-label={t('Colour mix')}>
        {READY.map((name) => (
          <button key={name} type="button" role="radio" aria-checked={chosen === name} className="mix-card" onClick={() => change((now) => withMix(now, READY_MIXES[name]))}>
            <span className="mix-strip" aria-hidden="true">
              {READY_MIXES[name].map((colour) => (
                <span key={colour} style={{ background: colour }} />
              ))}
            </span>
            {MIX_NAMES[name]()}
          </button>
        ))}
      </div>
      <div className="mix-colours" role="group" aria-label={t('The seven colours')}>
        {mixOf(theme).map((colour, i) => (
          // By its place: two of them may be the same.
          <label key={i} className="mix-colour" style={{ '--swatch': colour } as CSSProperties}>
            <input type="color" aria-label={t('Colour {n}', { n: i + 1 })} value={colour} onChange={(event) => change((now) => withColour(now, i + 1, event.target.value.toLowerCase()))} />
          </label>
        ))}
      </div>
      <p className="field-hint">{t('Press a colour to change it. The first is also the page’s, the third is for the buttons.')}</p>
      {places.length > 0 && (
        <details className="fold fold-plain">
          <summary>{t('The colour of each tile')}</summary>
          <div className="fold-body">
            <ul className="paint-list">
              {places.map((place) => (
                <li key={place.ref} data-within={place.within === undefined ? undefined : ''}>
                  <span className="paint-name">{place.title}</span>
                  <PaintSwatches theme={theme} of={place.ref} label={t('Colour of “{title}”', { title: place.title })} onPick={(number) => change((now) => withPaint(now, place.ref, number))} />
                </li>
              ))}
            </ul>
          </div>
        </details>
      )}
      <div className="paint-actions">
        {places.length > 1 && (
          <button type="button" className="button button-small" onClick={() => change((now) => mixedAnew(now, places))}>
            {t('Mix them anew')}
          </button>
        )}
        {theme.paints?.of && (
          <button type="button" className="button button-small" onClick={() => change(withoutPaint)}>
            {t('Original colours')}
          </button>
        )}
      </div>
    </section>
  );
}

/** The colours of the mix as a tile has them, light or dark as the board is. */
function PaintSwatches({ theme, of: ref, label, onPick }: { theme: ThemeFile; of: string; label: string; onPick: (number: number) => void }) {
  const mix = mixOf(theme);
  const scheme = themeScheme(theme, prefersDark());
  const chosen = paintOf(ref, theme.paints);
  return (
    <div className="paint-swatches" role="radiogroup" aria-label={label}>
      {mix.map((_, i) => {
        const { surface, fg } = painted(mix, i + 1, scheme);
        return (
          <button
            key={i}
            type="button"
            role="radio"
            aria-checked={chosen === i + 1}
            className="paint-swatch"
            aria-label={t('Colour {n}', { n: i + 1 })}
            style={{ '--swatch': surface, '--swatch-fg': fg } as CSSProperties}
            onClick={() => onPick(i + 1)}
          />
        );
      })}
    </div>
  );
}

/** From the menu of a tile or a folder: its colour. Each press shows on the board behind it; what is chosen last is kept. */
export function TileColourDialog({ board, of: ref, title, onClose }: { board: HasLook; of: string; title: string; onClose: () => void }) {
  const { draft, change } = useDraftLook(board);
  const modal = useModal(onClose);
  const titleId = useId();
  const label = t('Colour of “{title}”', { title });
  return (
    <dialog {...modal} className="dialog tile-colour-dialog" aria-labelledby={titleId} data-testid="tile-colour">
      <div className="dialog-body">
        <Head id={titleId} title={label} onClose={onClose} />
        <PaintSwatches theme={draft} of={ref} label={label} onPick={(number) => change((now) => withPaint(now, ref, number))} />
        <p className="field-hint">{t('You’ll find more colours in the settings under “Look”.')}</p>
      </div>
    </dialog>
  );
}
