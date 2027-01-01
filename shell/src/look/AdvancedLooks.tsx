// What goes further than a look's colours, in the settings: how its edges, shadows, titles and buttons are drawn, what the
// page is filled with, how a tile fills the screen, and CSS of the person's own. It is folded in until somebody wants it.

import { useId, useState } from 'react';
import { Segmented } from '../parts/Segmented.tsx';
import { prefersDark } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import { colourOf, resolveTheme, STYLE_LOOKS, type LookCss, type LookPaint, type ThemeFile, type ThemeTokens } from '../shared/index.ts';
import { BUTTONS, chosenWay, edgeColours, EDGES, fillColours, FULL_SCREENS, PAGES, shadowColours, SHADOWS, TITLES, withParts, type Chosen, type Way } from './part-choices.ts';
import { withoutAdvanced } from './theme-file.ts';
import { writtenCss } from './theme.ts';
import type { ChangeLook } from './use-draft.ts';

interface AdvancedLooksProps {
  theme: ThemeFile;
  change: ChangeLook;
  /** Shows CSS on the board itself, out of the settings. */
  onTryCss: (css: LookCss) => void;
}

export function AdvancedLooks({ theme, change, onTryCss }: AdvancedLooksProps) {
  const tokens = resolveTheme(theme, prefersDark());
  // A look with a drawing of its own has no other parts.
  const hasParts = !STYLE_LOOKS[theme.style].own?.length;
  // Somebody who comes back from CSS that they tried finds it where they wrote it.
  const [isOpen] = useState(() => writtenCss.get() !== null);
  return (
    <details className="fold fold-plain look-advanced" open={isOpen}>
      <summary>{t('Advanced looks')}</summary>
      <div className="fold-body">
        {hasParts ? <Parts theme={theme} tokens={tokens} change={change} /> : <p className="field-hint">{t('This look draws its edges, titles and buttons in its own way. In “Calm” and its versions you can change them.')}</p>}
        <OwnCssFields theme={theme} change={change} onTry={onTryCss} />
        <div>
          <button type="button" className="button button-small" disabled={!theme.parts && !theme.css} onClick={() => change(withoutAdvanced)}>
            {t('Undo what you set here')}
          </button>
        </div>
      </div>
    </details>
  );
}

function Parts({ theme, tokens, change }: { theme: ThemeFile; tokens: ThemeTokens; change: ChangeLook }) {
  const { page, tile, title, button, main, full } = theme.parts ?? {};
  const buttons = button || main ? { button, ...(main ? { main } : {}) } : undefined;
  return (
    <>
      <WayChoice
        label={t('Page')}
        ways={PAGES}
        chosen={chosenWay(PAGES, page?.fill, fillColours)}
        tokens={tokens}
        // What the look fills the page with shows where no background lies over it.
        onPick={(fill) => change((now) => withParts(fill === undefined ? now : { ...now, background: { kind: 'none' } }, { page: { fill } }))}
      />
      <WayChoice
        label={t('Edge of a tile')}
        ways={EDGES}
        chosen={chosenWay(EDGES, tile?.edge, edgeColours)}
        tokens={tokens}
        onPick={(edge) => change((now) => withParts(now, { tile: { ...now.parts?.tile, edge } }))}
      />
      <WayChoice
        label={t('Shadow of a tile')}
        ways={SHADOWS}
        chosen={chosenWay(SHADOWS, tile?.shadow, shadowColours)}
        tokens={tokens}
        onPick={(shadow) => change((now) => withParts(now, { tile: { ...now.parts?.tile, shadow } }))}
      />
      <WayChoice
        label={t('Title of a tile')}
        ways={TITLES}
        chosen={chosenWay(TITLES, title?.fill, fillColours)}
        tokens={tokens}
        onPick={(fill) => change((now) => withParts(now, { title: { ...now.parts?.title, fill } }))}
      />
      <section className="settings-section">
        <h4 className="settings-heading">{t('Where the title stands')}</h4>
        <Segmented
          label={t('Where the title stands')}
          value={title?.align}
          choices={[
            { value: undefined, label: t('From the look') },
            { value: 'left', label: t('Left') },
            { value: 'center', label: t('In the middle') },
          ]}
          onChoose={(align) => change((now) => withParts(now, { title: { ...now.parts?.title, align } }))}
        />
      </section>
      <WayChoice
        label={t('Buttons')}
        ways={BUTTONS}
        chosen={chosenWay(BUTTONS, buttons, () => ({}))}
        tokens={tokens}
        onPick={(made) => change((now) => withParts(now, { button: made?.button, main: made?.main }))}
      />
      <WayChoice label={t('A tile in full screen')} ways={FULL_SCREENS} chosen={chosenWay(FULL_SCREENS, full, () => ({}))} tokens={tokens} onPick={(full) => change((now) => withParts(now, { full }))} />
    </>
  );
}

interface WayChoiceProps<T> {
  label: string;
  ways: readonly Way<T>[];
  chosen: Chosen;
  tokens: ThemeTokens;
  /** Undefined is the look's own. */
  onPick: (made: T | undefined) => void;
}

/** The ways to draw a part, with the colours and the strength of the one that is chosen. */
function WayChoice<T>({ label, ways, chosen, tokens, onPick }: WayChoiceProps<T>) {
  const id = useId();
  const way = ways.find(({ name }) => name === chosen.name);
  const colours = way?.colours.map((own, i) => chosen.colours[i] ?? own) ?? [];
  const strength = chosen.strength || (way?.strength ?? 0);
  return (
    <section className="settings-section">
      <h4 className="settings-heading">{label}</h4>
      <Segmented
        label={label}
        className="segmented-wrap"
        value={chosen.name === null ? '' : chosen.name}
        choices={[{ value: undefined, label: t('From the look') }, ...ways.map((one) => ({ value: one.name, label: one.label() }))]}
        onChoose={(name) => {
          const picked = ways.find((one) => one.name === name);
          onPick(picked?.make(picked.colours, picked.strength ?? 0));
        }}
      />
      {way && colours.length > 0 && (
        <div className="look-colours">
          {colours.map((colour, i) => (
            <Colour
              key={i}
              label={colours.length > 1 ? t('Colour {number}', { number: i + 1 }) : t('Colour')}
              colour={colour}
              tokens={tokens}
              onPick={(picked) => onPick(way.make(colours.map((other, at) => (at === i ? picked : other)), strength))}
            />
          ))}
          {way.strength !== undefined && (
            <label className="look-strength" htmlFor={id}>
              <span>{t('Strength')}</span>
              <input id={id} type="range" min={5} max={100} step={5} value={strength} onChange={(event) => onPick(way.make(colours, Number(event.target.value)))} />
            </label>
          )}
        </div>
      )}
    </section>
  );
}

function Colour({ label, colour, tokens, onPick }: { label: string; colour: LookPaint; tokens: ThemeTokens; onPick: (colour: string) => void }) {
  return (
    <label className="look-colour">
      <input type="color" value={colourOf(colour, tokens)} onChange={(event) => onPick(event.target.value.toLowerCase())} />
      <span>{label}</span>
    </label>
  );
}

const PARTS_OF_CSS = ['page', 'tiles'] as const;

/** CSS that the person writes themselves. It shows on the board before it is kept, as a look that is tried does. */
function OwnCssFields({ theme, change, onTry }: { theme: ThemeFile; change: ChangeLook; onTry: (css: LookCss) => void }) {
  const has = theme.css ?? theme.wears?.css ?? {};
  const [css, setCss] = useState(() => writtenCss.get() ?? has);
  const id = useId();
  const isWritten = PARTS_OF_CSS.some((part) => (css[part] ?? '').trim() !== (has[part] ?? '').trim());
  const label = { page: t('For the board'), tiles: t('Inside your own tiles') };
  return (
    <section className="settings-section look-css">
      <h4 className="settings-heading">{t('Your own CSS')}</h4>
      <p className="field-hint">
        {t('With CSS you can change how everything on your board is drawn. It can also hide things you need, and an update of Tilee may break it. Only you see it, and a look with CSS can’t be shared.')}
      </p>
      <p className="field-hint">{t('Your board shows without it while something asks for your permission, and while the settings are open. So {address} always gets you back here.', { address: `${window.location.origin}/settings/look` })}</p>
      {PARTS_OF_CSS.map((part) => (
        <label key={part} className="field" htmlFor={`${id}-${part}`}>
          <span>{label[part]}</span>
          <textarea
            id={`${id}-${part}`}
            className="input look-css-text"
            rows={5}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            maxLength={16_000}
            // i18n-ignore: CSS is CSS in every language.
            placeholder={part === 'page' ? '.board-title { letter-spacing: 0.1em; }' : '.t-figure { font-style: italic; }'}
            value={css[part] ?? ''}
            onChange={(event) => setCss((now) => ({ ...now, [part]: event.target.value }))}
          />
        </label>
      ))}
      <div className="look-css-actions">
        <button
          type="button"
          className="button button-small button-primary"
          disabled={!isWritten}
          onClick={() => {
            const written = Object.fromEntries(PARTS_OF_CSS.flatMap((part) => (css[part]?.trim() ? [[part, css[part]]] : [])));
            writtenCss.set(written);
            onTry(written);
          }}
        >
          {t('Try it on the board')}
        </button>
        <button
          type="button"
          className="button button-small"
          disabled={!has.page && !has.tiles}
          onClick={() => {
            setCss({});
            writtenCss.set(null);
            // The look's own stays out as long as the theme has an empty one.
            change((now) => ({ ...now, css: now.wears?.css ? {} : undefined }));
          }}
        >
          {t('Take it off')}
        </button>
      </div>
    </section>
  );
}
