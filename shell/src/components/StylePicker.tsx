// The looks as cards, each with a small board drawn in the look itself, and the ready-made variants of
// one look as smaller cards. A set of cards is one radio group. Each is a button of its own, so that the
// arrow keys, which would change the board at every step and drop an accent or a font chosen before,
// choose nothing. The question at the start (ChooseLook.tsx) shows the same looks.

import { useEffect } from 'react';
import { lookTones, STYLE_LOOKS, THEME_STYLES, themeCssVariables, themeScheme, variantsOf, type ThemeFile, type ThemeStyle, type ThemeVariant } from '@tilee/hub/shared';
import { prefersDark } from '../hooks.ts';
import { formatDate, t } from '../i18n/index.ts';
import { drawnTheme } from '../lite.ts';
import { lookFonts } from '../looks/fonts.ts';
import { chosenVariant, lookStyle } from '../theme-file.ts';
import { CheckIcon } from './icons.tsx';

interface LookText {
  name: () => string;
  text: () => string;
  /** What its accent is, where it is more than an accent, and the line that says so. */
  accent?: { name: () => string; hint: () => string };
  /** What its own colours are called among its variants. */
  own?: () => string;
}

/** The styles that are looks of their own; the others are variants of one (looks.ts, `variantOf`). */
type Look = Exclude<ThemeStyle, ThemeVariant>;

const LOOK_TEXT: Record<Look, LookText> = {
  day: { name: () => t('Calm'), text: () => t('Your day first, quiet lines'), own: () => t('Calm') },
  glaze: {
    name: () => t('Glazed tiles'),
    text: () => t('Square tiles, a pattern from your board’s name'),
    accent: { name: () => t('Colour of the glaze'), hint: () => t('It colours the day, the folders and the pattern.') },
  },
  leaf: {
    name: () => t('Tear-off calendar'),
    text: () => t('A calendar block, heavy rules, red for today'),
    accent: { name: () => t('Second colour of the print'), hint: () => t('It marks what is about today, and the binding of the block.') },
  },
  lines: { name: () => t('One line each'), text: () => t('Two colours, a list, and what counts today open'), own: () => t('Pink and ink') },
  terminal: { name: () => t('Terminal'), text: () => t('Line frames, block figures, Chat as a prompt'), own: () => t('Black and white') },
  contrast: { name: () => t('Contrast'), text: () => t('Strongest for reading') },
};

const VARIANT_NAMES: Record<ThemeVariant, () => string> = {
  calm: () => t('First version'),
  atelier: () => t('Atelier'),
  clean: () => t('Clean'),
  paper: () => t('Paper'),
  soft: () => t('Soft'),
  neon: () => t('Neon'),
  mint: () => t('Mint and forest'),
  butter: () => t('Butter and plum'),
  sky: () => t('Sky and oxblood'),
  stone: () => t('Stone and black'),
  green: () => t('Green'),
  amber: () => t('Amber'),
  blue: () => t('Blue'),
};

const LOOKS = THEME_STYLES.filter((style): style is Look => !STYLE_LOOKS[style].variantOf);

/** What the settings and the question at the start call the look of a theme. */
export const lookText = (theme: Pick<ThemeFile, 'style'>): LookText => LOOK_TEXT[lookStyle(theme) as Look];

/** The looks, for the settings and for the question at the start. */
export function LookCards({ theme, label, onPick }: { theme: ThemeFile; label: string; onPick: (style: ThemeStyle) => void }) {
  return (
    <div className="style-cards" role="radiogroup" aria-label={label}>
      {LOOKS.map((style) => {
        const { name, text } = LOOK_TEXT[style];
        return <StyleCard key={style} drawn={{ style }} name={name()} text={text()} selected={lookStyle(theme) === style} theme={theme} onPick={() => onPick(style)} />;
      })}
    </div>
  );
}

/** The ready-made variants of the look that shows, its own colours first. */
export function VariantCards({ theme, onPick }: { theme: ThemeFile; onPick: (variant: ThemeVariant | undefined) => void }) {
  const style = lookStyle(theme);
  const chosen = chosenVariant(theme);
  return (
    <div className="style-cards style-cards-small" role="radiogroup" aria-label={t('Variant')}>
      {[undefined, ...variantsOf(style)].map((variant) => (
        <StyleCard
          key={variant ?? ''}
          drawn={{ style, variant }}
          name={variant ? VARIANT_NAMES[variant]() : (lookText(theme).own?.() ?? lookText(theme).name())}
          selected={chosen === variant}
          theme={theme}
          onPick={() => onPick(variant)}
        />
      ))}
    </div>
  );
}

type Drawn = Pick<ThemeFile, 'style' | 'variant'>;

/** A press on the one that shows changes nothing: what the person adjusted stays. */
function StyleCard({ drawn, name, text, selected, theme, onPick }: { drawn: Drawn; name: string; text?: string; selected: boolean; theme: ThemeFile; onPick: () => void }) {
  return (
    <button type="button" role="radio" aria-checked={selected} className="style-card" onClick={selected ? undefined : onPick} aria-label={text === undefined ? name : t('{style}: {text}', { style: name, text })}>
      <StyleSample drawn={drawn} theme={theme} />
      <span className="style-name">
        {selected && <CheckIcon size={11} />}
        {name}
      </span>
      {text !== undefined && <span className="style-text">{text}</span>}
    </button>
  );
}

/**
 * A few parts of a board in the style's own colours and font, light or dark as the board is: the day,
 * a tile with a figure, one with rows to tick. A look changes the drawing in its own stylesheet
 * (`.style-sample[data-sample='<key>']`).
 */
function StyleSample({ drawn: { style, variant }, theme }: { drawn: Drawn; theme: ThemeFile }) {
  const sample: ThemeFile = { ...theme, style, variant, palette: undefined, accent: undefined, radius: undefined, font: undefined, background: { kind: 'none' }, tileOpacity: 1 };
  const look = drawnTheme(sample, themeScheme(sample, prefersDark()) === 'dark');
  useEffect(() => void lookFonts(style), [style]);
  return (
    <span className="style-sample" data-sample={style} data-variant={variant} style={{ ...themeCssVariables(look), ...lookTones(look) } as React.CSSProperties} aria-hidden="true">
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
