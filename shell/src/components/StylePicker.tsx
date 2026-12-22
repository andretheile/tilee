// The styles as cards, each with a small board drawn in the style itself: the looks first, large, and
// the styles from before them under "Earlier styles", which is open while the board has one of those.
// The cards are one radio group. Each is a button of its own, so that the arrow keys, which would
// change the board at every step and drop an accent or a font chosen before, choose nothing. The
// question at the start (ChooseLook.tsx) shows the looks alone.

import { useEffect, useState } from 'react';
import { lookTones, STYLE_LOOKS, THEME_STYLES, themeCssVariables, themeScheme, type ThemeFile, type ThemeStyle } from '@tilee/hub/shared';
import { prefersDark } from '../hooks.ts';
import { formatDate, t } from '../i18n/index.ts';
import { drawnTheme } from '../lite.ts';
import { lookFonts } from '../looks/fonts.ts';
import { CheckIcon } from './icons.tsx';

interface StyleText {
  name: () => string;
  text: () => string;
  /** For a look that brings some settings itself (looks.ts, `own`): the line that stands in their place. */
  brings?: () => string;
}

export const STYLE_TEXT: Record<ThemeStyle, StyleText> = {
  day: { name: () => t('Calm'), text: () => t('Your day first, quiet lines') },
  glaze: {
    name: () => t('Glazed tiles'),
    text: () => t('Square tiles, a pattern from your board’s name'),
    brings: () => t('Glazed tiles brings its own font, corners, spacing and background. The accent is the glaze.'),
  },
  leaf: {
    name: () => t('Tear-off calendar'),
    text: () => t('A calendar block, heavy rules, red for today'),
    brings: () => t('Tear-off calendar brings its own colours, font, corners, spacing and background.'),
  },
  lines: {
    name: () => t('One line each'),
    text: () => t('Two colours, a list, and what counts today open'),
    brings: () => t('One line each brings its own colours, font, corners, spacing and background.'),
  },
  terminal: {
    name: () => t('Terminal'),
    text: () => t('Line frames, block figures, Chat as a prompt'),
    brings: () => t('Terminal brings its own colours, font, corners, spacing and background.'),
  },
  calm: { name: () => t('Calm, first version'), text: () => t('Clear to read, quiet lines') },
  atelier: { name: () => t('Atelier'), text: () => t('Ceramic stone and terracotta') },
  clean: { name: () => t('Clean'), text: () => t('Calm and plain') },
  paper: { name: () => t('Paper'), text: () => t('Warm paper and ink') },
  contrast: { name: () => t('Contrast'), text: () => t('Strongest for reading') },
  soft: { name: () => t('Soft'), text: () => t('Pastel, floating tiles') },
  neon: { name: () => t('Neon'), text: () => t('Dark, with a glow') },
};

const LOOKS = THEME_STYLES.filter((style) => !STYLE_LOOKS[style].earlier);
const EARLIER = THEME_STYLES.filter((style) => STYLE_LOOKS[style].earlier);

interface PickerProps {
  /** The board's, for light or dark and for the style that shows now. */
  theme: ThemeFile;
  onPick: (style: ThemeStyle) => void;
}

const cards = (styles: readonly ThemeStyle[], { theme, onPick }: PickerProps) =>
  styles.map((style) => <StyleCard key={style} style={style} selected={theme.style === style} theme={theme} onPick={() => onPick(style)} />);

/** The looks alone, for the question at the start. */
export function LookCards(props: PickerProps) {
  return (
    <div className="style-cards" role="radiogroup" aria-label={t('Look')}>
      {cards(LOOKS, props)}
    </div>
  );
}

export function StylePicker(props: PickerProps) {
  const [unfolded, setUnfolded] = useState(() => EARLIER.includes(props.theme.style));
  return (
    <div className="style-picker" role="radiogroup" aria-label={t('Style')}>
      <div className="style-cards">{cards(LOOKS, props)}</div>
      <details className="fold" open={unfolded} onToggle={(event) => setUnfolded(event.currentTarget.open)}>
        <summary>{t('Earlier styles')}</summary>
        <div className="style-cards style-cards-small">{cards(EARLIER, props)}</div>
      </details>
    </div>
  );
}

function StyleCard({ style, selected, theme, onPick }: { style: ThemeStyle; selected: boolean; theme: ThemeFile; onPick: () => void }) {
  const name = STYLE_TEXT[style].name();
  const text = STYLE_TEXT[style].text();
  return (
    <button type="button" role="radio" aria-checked={selected} className="style-card" onClick={onPick} aria-label={t('{style}: {text}', { style: name, text })}>
      <StyleSample style={style} theme={theme} />
      <span className="style-name">
        {selected && <CheckIcon size={11} />}
        {name}
      </span>
      <span className="style-text">{text}</span>
    </button>
  );
}

/**
 * A few parts of a board in the style's own colours and font, light or dark as the board is: the day,
 * a tile with a figure, one with rows to tick. A look changes the drawing in its own stylesheet
 * (`.style-sample[data-sample='<key>']`).
 */
function StyleSample({ style, theme }: { style: ThemeStyle; theme: ThemeFile }) {
  const sample: ThemeFile = { ...theme, style, palette: undefined, accent: undefined, radius: undefined, font: undefined, background: { kind: 'none' }, tileOpacity: 1 };
  const look = drawnTheme(sample, themeScheme(sample, prefersDark()) === 'dark');
  useEffect(() => void lookFonts(style), [style]);
  return (
    <span className="style-sample" data-sample={style} style={{ ...themeCssVariables(look), ...lookTones(look) } as React.CSSProperties} aria-hidden="true">
      <span className="style-day">{formatDate(Date.now(), { weekday: 'long' })}</span>
      <span className="style-tile">
        <span className="style-figure">{formatDate(Date.now(), { day: 'numeric' })}</span>
        <span className="style-line" />
        <span className="style-line style-line-short" />
      </span>
      <span className="style-tile">
        <span className="style-row" />
        <span className="style-row" />
        <span className="style-chip" />
      </span>
    </span>
  );
}
