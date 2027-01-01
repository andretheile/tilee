// The looks as cards, each with a small board drawn in the look itself, and as smaller cards the
// ready-made variants of one look, the patterns of a look that has one, and the looks of the person's
// own. A set of cards is one radio
// group. Each is a button of its own, so that the arrow keys, which would change the board at every step
// and drop an accent or a font chosen before, choose nothing. The question at the start
// (ChooseLook.tsx) shows the same looks.

import { useEffect, type ReactNode } from 'react';
import type { OwnLook } from '../server/index.ts';
import { lookTones, pageParts, STYLE_LOOKS, THEME_PATTERNS, THEME_STYLES, themeCssVariables, themeScheme, variantsOf, type ThemeFile, type ThemePattern, type ThemeStyle, type ThemeVariant } from '../shared/index.ts';
import { prefersDark } from '../parts/hooks.ts';
import { formatDate, language, t } from '../i18n/index.ts';
import { drawnTheme } from '../parts/lite.ts';
import { lookFonts } from '../parts/fonts.ts';
import { chosenVariant, lookStyle } from './theme-file.ts';
import { CheckIcon } from '../parts/icons.tsx';
import { Ornament } from './Ornament.tsx';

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
  tilee: { name: () => t('Coloured tiles'), text: () => t('Each tile in a colour of its own, in calm shades') },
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

const PATTERN_NAMES: Record<ThemePattern, () => string> = {
  arches: () => t('Arches'),
  leaves: () => t('Leaves'),
  diamonds: () => t('Diamonds'),
  checks: () => t('Chequered'),
  none: () => t('No pattern'),
};

const LOOKS = THEME_STYLES.filter((style): style is Look => !STYLE_LOOKS[style].variantOf);

/** What the settings and the question at the start call the look of a theme. */
export const lookText = (theme: Pick<ThemeFile, 'style'>): LookText => LOOK_TEXT[lookStyle(theme) as Look];

/** What a look of the person's own is called in the page's language. */
export const ownLookTitle = ({ title, titles }: Pick<OwnLook, 'title' | 'titles'>): string => titles?.[language()] ?? title;

/** The looks, for the settings and for the question at the start. */
export function LookCards({ theme, label, onPick }: { theme: ThemeFile; label: string; onPick: (style: ThemeStyle) => void }) {
  return (
    <div className="style-cards" role="radiogroup" aria-label={label}>
      {LOOKS.map((style) => {
        const { name, text } = LOOK_TEXT[style];
        return (
          <StyleCard key={style} name={name()} text={text()} selected={!theme.look && lookStyle(theme) === style} onPick={() => onPick(style)}>
            <StyleSample drawn={{ style }} theme={theme} />
          </StyleCard>
        );
      })}
    </div>
  );
}

interface OwnLookCardsProps {
  looks: readonly OwnLook[];
  theme: ThemeFile;
  /** The one whose removal is being asked about. */
  asked: string | undefined;
  onPick: (look: OwnLook) => void;
  /** Left out where there is nobody to share with. */
  onShare?: (look: OwnLook) => void;
  onRemove: (look: OwnLook) => void;
}

/** The looks of the person's own, each with the buttons that share and remove it. */
export function OwnLookCards({ looks, theme, asked, onPick, onShare, onRemove }: OwnLookCardsProps) {
  return (
    <ul className="style-cards own-looks" aria-label={t('Your looks')}>
      {looks.map((look) => {
        const title = ownLookTitle(look);
        return (
          <li key={look.name} data-look={look.name}>
            <StyleCard name={title} selected={theme.look === look.name} onPick={() => onPick(look)}>
              <StyleSample drawn={{ style: look.base, wears: look.wears }} theme={theme} />
            </StyleCard>
            <div className="own-look-actions">
              {onShare && look.wears.css && <span className="own-look-note">{t('Has CSS, so it is only for you')}</span>}
              {onShare && !look.wears.css && (
                <button type="button" className="link-button" aria-label={t('Share the look “{title}”…', { title })} aria-haspopup="dialog" onClick={() => onShare(look)}>
                  {t('Share…')}
                </button>
              )}
              <button type="button" className="link-button" aria-label={t('Remove {title}', { title })} aria-expanded={asked === look.name} onClick={() => onRemove(look)}>
                {t('Remove')}
              </button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** The ready-made variants of the look that shows, its own colours first. */
export function VariantCards({ theme, onPick }: { theme: ThemeFile; onPick: (variant: ThemeVariant | undefined) => void }) {
  const style = lookStyle(theme);
  const chosen = chosenVariant(theme);
  return (
    <div className="style-cards style-cards-small" role="radiogroup" aria-label={t('Version')}>
      {[undefined, ...variantsOf(style)].map((variant) => (
        <StyleCard
          key={variant ?? ''}
          name={variant ? VARIANT_NAMES[variant]() : (lookText(theme).own?.() ?? lookText(theme).name())}
          selected={chosen === variant}
          onPick={() => onPick(variant)}
        >
          <StyleSample drawn={{ style, variant }} theme={theme} />
        </StyleCard>
      ))}
    </div>
  );
}

/** The patterns of the look that shows, each a piece in the board's own colours: the one from the board's name first, no pattern last. */
export function PatternCards({ theme, boardName, onPick }: { theme: ThemeFile; boardName: string; onPick: (pattern: ThemePattern | undefined) => void }) {
  return (
    <div className="style-cards style-cards-small" role="radiogroup" aria-label={t('Pattern')}>
      {[undefined, ...THEME_PATTERNS].map((pattern) => (
        <StyleCard key={pattern ?? ''} name={pattern ? PATTERN_NAMES[pattern]() : t('From your board’s name')} selected={theme.pattern === pattern} onPick={() => onPick(pattern)}>
          <span className="style-sample style-pattern" aria-hidden="true">
            <Ornament mosaic={pattern ?? 'name'} name={boardName} x={3} y={-1} columns={4} rows={2} />
          </span>
        </StyleCard>
      ))}
    </div>
  );
}

/** A look in light and in dark, whichever of the two the board is in now. */
export const LookSamples = ({ look, theme }: { look: OwnLook; theme: ThemeFile }) => (
  <div className="look-samples">
    {(['light', 'dark'] as const).map((mode) => (
      <StyleSample key={mode} drawn={{ style: look.base, wears: look.wears }} theme={{ ...theme, mode }} />
    ))}
  </div>
);

/** A press on the one that shows changes nothing: what the person adjusted stays. */
function StyleCard({ name, text, selected, onPick, children }: { name: string; text?: string; selected: boolean; onPick: () => void; children: ReactNode }) {
  return (
    <button type="button" role="radio" aria-checked={selected} className="style-card" onClick={selected ? undefined : onPick} title={text} aria-label={text === undefined ? name : t('{style}: {text}', { style: name, text })}>
      {children}
      <span className="style-name">
        {selected && <CheckIcon size={11} />}
        {name}
      </span>
    </button>
  );
}

/**
 * A few parts of a board in the style's own colours and font, light or dark as the board is: the day,
 * a tile with a figure, one with rows to tick. A look changes the drawing in its own stylesheet
 * (`.style-sample[data-sample='<key>']`), and the parts of a look made of values are drawn as on the board.
 */
export function StyleSample({ drawn: { style, variant, wears }, theme }: { drawn: Pick<ThemeFile, 'style' | 'variant' | 'wears'>; theme: ThemeFile }) {
  const sample: ThemeFile = { ...theme, style, variant, wears, palette: undefined, accent: undefined, radius: undefined, font: undefined, parts: undefined, background: { kind: 'none' }, tileOpacity: 1 };
  const look = drawnTheme(sample, themeScheme(sample, prefersDark()) === 'dark');
  const { variables, marks } = pageParts(look);
  useEffect(() => void lookFonts(style), [style]);
  return (
    <span className="style-sample" data-sample={style} data-variant={variant} data-parts={marks || undefined} style={{ ...themeCssVariables(look), ...lookTones(look), ...variables } as React.CSSProperties} aria-hidden="true">
      <span className="style-day">{formatDate(Date.now(), { weekday: 'long' })}</span>
      <span className="style-tile">
        <span className="style-figure">{formatDate(Date.now(), { day: 'numeric' })}</span>
        <span className="style-line" />
        <span className="style-line style-line-short" />
      </span>
      <span className="style-tile">
        <span className="style-title" />
        <span className="style-row" />
        <span className="style-row" />
        <span className="style-chip" />
      </span>
    </span>
  );
}
