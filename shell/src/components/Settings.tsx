// Server mode: the contents of the settings' own entries (the window is SettingsWindow.tsx). "Look" changes theme.json: the board
// shows every change at once, and the theme goes to the workspace 600 ms after the last one, where
// the runner commits it, so it is part of the history. "Models and internet" chooses the model and thinking level
// for the builder, the assistant and routines, and how much internet the assistant and routines have
// with the list of sites; those live in the hub. "Secrets" holds the keys and
// tokens that widgets' scripts need, which live in the workspace only (Secrets.tsx).

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  AGENT_LABELS,
  AGENT_NAMES,
  BACKGROUND_BLUR_MAX,
  BACKGROUND_DIM_MAX,
  COLOR_PLATES,
  DEFAULT_THEME,
  FONT_STACKS,
  GRADIENT_PRESETS,
  INTERNET_KINDS,
  INTERNET_LEVELS,
  INTERNET_SITES_MAX,
  internetFit,
  MODEL_NAME_MAX,
  modelNameProblem,
  RUN_KINDS,
  STYLE_PRESETS,
  THEME_PALETTES,
  THEME_STYLES,
  themeScheme,
  TILE_OPACITY_MIN,
  type AgentName,
  type GradientPreset,
  type InternetKind,
  type InternetLevel,
  type RunKind,
  type ThemeBackground,
  type ThemeFile,
  type ThemeFont,
  type ThemeFontSize,
  type ThemePalette,
  type ThemeStyle,
} from '@tilee/hub/shared';
import { canReach, editWaits, errorSentence, HubError, loadPage, type BoardClient, type ClientState } from '../client.ts';
import { revealNextLook, useReveal } from '../hooks.ts';
import { formatNumber, t, tx } from '../i18n/index.ts';
import { chooseLite, drawnTheme, lite } from '../lite.ts';
import { canStayAwake, chooseWall, keepNight, readNight, type Night } from '../wall.ts';
import { screenHint } from './Wall.tsx';
import { cannotText, levelName, levelText } from '../internet.ts';
import { GRADIENTS } from './Backdrop.tsx';
import { BoardHistory } from './History.tsx';
import { CheckIcon, ExternalIcon, ImageIcon, PlugIcon, PlusIcon, SpinnerIcon, TrashIcon, WarningIcon } from './icons.tsx';
import { LanguageChoice } from './LanguageSwitch.tsx';
import { WaitingForWorkspace } from './Waking.tsx';

/** The look is sent this long after the last change. */
const SEND_AFTER_MS = 600;

const STYLE_TEXT: Record<ThemeStyle, { name: () => string; text: () => string }> = {
  calm: { name: () => t('Calm'), text: () => t('Clear to read, quiet lines') },
  atelier: { name: () => t('Atelier'), text: () => t('Ceramic stone and terracotta') },
  clean: { name: () => t('Clean'), text: () => t('Calm and plain') },
  paper: { name: () => t('Paper'), text: () => t('Warm paper and ink') },
  contrast: { name: () => t('Contrast'), text: () => t('Strongest for reading') },
  soft: { name: () => t('Soft'), text: () => t('Pastel, floating tiles') },
  neon: { name: () => t('Neon'), text: () => t('Dark, with a glow') },
};

const PALETTE_NAMES: Record<ThemePalette, () => string> = {
  travertine: () => t('Travertine'),
  alabaster: () => t('Alabaster'),
  linen: () => t('Linen'),
  sage: () => t('Sage'),
  slate: () => t('Slate'),
  clay: () => t('Clay'),
};

const ACCENTS = ['#c44628', '#b4532a', '#1d5a3b', '#2b59c3', '#4f7cff', '#d9468f', '#b7791f', '#0f766e', '#57534e'];

const FONTS: { value: ThemeFont; label: () => string }[] = [
  { value: 'atelier', label: () => t('Atelier') },
  { value: 'system', label: () => t('System') },
  { value: 'serif', label: () => t('Serif') },
  { value: 'mono', label: () => t('Mono') },
  { value: 'rounded', label: () => t('Rounded') },
];

/** `shown`: the size of the letter that stands for the choice, a step of the page's type scale. */
const SIZES: { value: ThemeFontSize; label: string; shown: string; name: () => string }[] = [
  { value: 'small', label: 'A', shown: 'var(--fs-xs)', name: () => t('Small') },
  { value: 'medium', label: 'A', shown: 'var(--fs-l)', name: () => t('Medium') },
  { value: 'large', label: 'A', shown: 'var(--fs-xl)', name: () => t('Large') },
  { value: 'xlarge', label: 'A', shown: 'var(--fs-2xl)', name: () => t('Extra large') },
];

const GRADIENT_NAMES: Record<GradientPreset, () => string> = {
  travertine: () => t('Travertine'),
  terracotta: () => t('Terracotta'),
  moss: () => t('Moss'),
  mist: () => t('Mist'),
  ember: () => t('Ember'),
  meadow: () => t('Meadow'),
  dusk: () => t('Dusk'),
  aurora: () => t('Aurora'),
};

/** A share of 0 to 1 as a percentage in the page's way of writing it: "35%" or "35 %". */
function percent(share: number): string {
  return formatNumber(share, { style: 'percent', maximumFractionDigits: 0 });
}

/**
 * The settings' Look. The language and the drawing are not part of the look, which the workspace
 * keeps: they are first here, outside the look's fields, and work while the workspace is offline; so
 * is the wall mode, this browser's as the drawing is. The board's history is
 * last: its saved versions are the board's as it looked and was arranged. Whether the workspace may
 * sleep stands with the workspace, in the Agents view.
 */
export function LookEntry({ state, client }: { state: ClientState; client: BoardClient }) {
  return (
    <div className="settings-body">
      <LanguageChoice client={client} />
      <DrawingChoice />
      <WallChoice />
      <LookSettings state={state} client={client} />
      <BoardHistory state={state} client={client} />
    </div>
  );
}

/** "Drawing": full, or lite for slow devices (lite.ts), in this browser only. Choosing loads the page again. */
function DrawingChoice() {
  const name = useId();
  return (
    <section className="settings-section" data-testid="drawing-choice">
      <h3 className="settings-heading">{t('Drawing')}</h3>
      <div className="segmented" role="radiogroup" aria-label={t('Drawing')}>
        {([false, true] as const).map((on) => (
          <label key={String(on)}>
            <input type="radio" name={name} checked={lite === on} onChange={() => chooseLite(on)} />
            <span>{on ? t('Lite') : t('Full')}</span>
          </label>
        ))}
      </div>
      <p className="field-hint">{t('Lite leaves out the background, blur, shadows and animations, for slow devices. Kept in this browser.')}</p>
    </section>
  );
}

/**
 * The wall mode (wall.ts), in this browser only: when it is black, and the button that starts it. A
 * button, not a switch: on a wall there are no settings, and its way out is on the wall itself.
 */
function WallChoice() {
  const hint = useId();
  const [night, setNight] = useState(readNight);
  const change = (patch: Partial<Night>) => {
    const next = { ...night, ...patch };
    setNight(next);
    keepNight(next);
  };
  return (
    <section className="settings-section wall-choice" data-testid="wall-choice">
      <h3 className="settings-heading">{t('Wall mode')}</h3>
      <p className="field-hint">
        {t('For a tablet on the wall: only the tiles, all day. To leave it, press the screen, then the button that shows in the corner. Kept in this browser.')}{' '}
        <a href="/help#wall">{t('How to set it up')}</a>
      </p>
      <label className="page-switch">
        <span className="switch">
          <input type="checkbox" aria-label={t('Black at night')} aria-describedby={hint} checked={night.on} onChange={(event) => change({ on: event.target.checked })} />
          <span />
        </span>
        <span className="page-switch-text">
          <span className="page-switch-name">{t('Black at night')}</span>
          <span className="field-hint" id={hint}>
            {t('A touch shows the board for a minute. The page can only turn black: the light behind the screen stays on.')}
          </span>
        </span>
      </label>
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
      <p className="field-hint">{canStayAwake ? t('The screen stays awake while the board shows.') : screenHint()}</p>
      <button type="button" className="button" onClick={() => chooseWall(true)}>
        {t('Start the wall mode')}
      </button>
    </section>
  );
}

/**
 * Whether the account's workspace sleeps while nobody uses it, what that
 * means, and the account's own switch (PATCH /api/account). Shown only where the server can put this
 * workspace to sleep (`sleep.possible`); elsewhere, and on a server without sleeping, nothing. In the
 * Agents view, the workspace's entry, where it works while the workspace is away: the hub keeps it.
 */
export function SleepChoice({ state, client, className }: { state: ClientState; client: BoardClient; className?: string }) {
  const sleep = state.board?.workspace?.sleep;
  const hint = useId();
  // The choice on its way to the hub shows at once; a choice the hub did not keep goes back.
  const [saving, setSaving] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  if (!sleep?.possible) return null;
  const on = saving ?? sleep.on;
  const change = async (next: boolean) => {
    setSaving(next);
    setFailed(false);
    try {
      await client.setSleep(next);
    } catch {
      setFailed(true);
    } finally {
      setSaving(null);
    }
  };
  return (
    <section className={className ? `settings-section ${className}` : 'settings-section'} data-testid="sleep-choice" data-on={on ? '' : undefined}>
      <h3 className="settings-heading">{t('Sleeping')}</h3>
      <label className="page-switch">
        <span className="switch">
          {/* Not disabled while it saves, which would take the focus from a keyboard; a change meanwhile waits for the answer. */}
          <input
            type="checkbox"
            aria-label={t('Let your workspace sleep')}
            aria-describedby={hint}
            aria-busy={saving !== null || undefined}
            checked={on}
            onChange={(event) => {
              if (saving === null) void change(event.target.checked);
            }}
          />
          <span />
        </span>
        <span className="page-switch-text">
          <span className="page-switch-name">{t('Let your workspace sleep')}</span>
          <span className="field-hint" id={hint}>
            {on
              ? t('Your workspace sleeps while nobody uses it, and wakes when you open your board or something is due, such as a routine. Waking takes a few seconds.')
              : t('Your workspace stays awake all the time. Switched on, it sleeps while nobody uses it, and wakes when you open your board or something is due.')}
          </span>
        </span>
      </label>
      {failed && (
        <p className="field-hint" role="alert">
          {t('Your choice could not be saved. Try again in a moment.')}
        </p>
      )}
    </section>
  );
}

// --- Look ---------------------------------------------------------------------------------

/**
 * A theme as it is written: the style always, also the default's (a chosen style
 * survives a later change of the default); palette, accent, radius and font only when chosen; the
 * background without empty fields.
 */
function tidy(theme: ThemeFile): ThemeFile {
  const out: ThemeFile = {
    version: 1,
    mode: theme.mode,
    style: theme.style,
    fontSize: theme.fontSize,
    density: theme.density,
    background: theme.background,
    tileOpacity: theme.tileOpacity,
  };
  if (theme.palette !== undefined) out.palette = theme.palette;
  if (theme.accent !== undefined) out.accent = theme.accent;
  if (theme.radius !== undefined) out.radius = theme.radius;
  if (theme.font !== undefined) out.font = theme.font;
  return out;
}

function prefersDark(): boolean {
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}

function LookSettings({ state, client }: { state: ClientState; client: BoardClient }) {
  const board = state.board;
  // The look wakes a sleeping workspace, or saves directly on the hub.
  const online = canReach(board?.workspace) || state.workspaceMode === 'hub';
  const [draft, setDraft] = useState<ThemeFile>(() => tidy(board?.theme ?? DEFAULT_THEME));
  const latest = useRef(draft);
  const timer = useRef<number | undefined>(undefined);
  const dirty = useRef(false);

  const save = (theme: ThemeFile) => {
    window.clearTimeout(timer.current);
    dirty.current = false;
    void client.saveTheme(theme);
  };

  /** Shows the change at once (the person's own: the only one that plays the reveal); sends it a moment after the last one. */
  const change = (next: ThemeFile) => {
    const theme = tidy(next);
    latest.current = theme;
    setDraft(theme);
    revealNextLook();
    client.previewTheme(theme);
    dirty.current = true;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => save(theme), SEND_AFTER_MS);
  };
  const set = (patch: Partial<ThemeFile>) => change({ ...latest.current, ...patch });

  // Closing sends what is still waiting, or drops a preview that was never changed.
  useEffect(
    () => () => {
      if (dirty.current) save(latest.current);
      else client.previewTheme(null);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const scheme = themeScheme(draft, prefersDark());
  const preset = STYLE_PRESETS[draft.style];
  const tokens = drawnTheme(draft, scheme === 'dark');
  const background = draft.background;
  const ids = { mode: useId(), accent: useId(), radius: useId(), dim: useId(), blur: useId(), opacity: useId() };

  return (
    <fieldset className="settings-body" disabled={!online}>
      {!online && (
        <p className="dialog-notice" role="status">
          <PlugIcon size={13} /> {t('Your workspace is offline, so the look cannot be changed now: the runner writes it into your board. Start it, then try again.')}
        </p>
      )}
      {online && editWaits(state, 'theme') && <WaitingForWorkspace />}

      <section className="settings-section">
        <h3 className="settings-heading">{t('Light or dark')}</h3>
        <div className="segmented" role="radiogroup" aria-label={t('Light or dark')}>
          {(['auto', 'light', 'dark'] as const).map((mode) => (
            <label key={mode}>
              <input type="radio" name={ids.mode} checked={draft.mode === mode} onChange={() => set({ mode })} />
              <span>{mode === 'auto' ? t('Automatic') : mode === 'light' ? t('Light') : t('Dark')}</span>
            </label>
          ))}
        </div>
        {draft.mode === 'auto' && preset.darkFirst && <p className="field-hint">{t('Neon is made for the dark, so Automatic shows it dark.')}</p>}
      </section>

      <section className="settings-section">
        <h3 className="settings-heading">{t('Style')}</h3>
        <div className="style-cards" role="radiogroup" aria-label={t('Style')}>
          {/* Every style, Soft and Neon too: a board may have one, and whoever leaves it can come back. */}
          {THEME_STYLES.map((style) => (
            <StyleCard
              key={style}
              style={style}
              selected={draft.style === style}
              theme={draft}
              // A style brings its own colour plate, accent, corners and font; choosing one starts from them.
              onPick={() => change({ ...latest.current, style, palette: undefined, accent: undefined, radius: undefined, font: undefined })}
            />
          ))}
        </div>
      </section>

      <section className="settings-section">
        <h3 className="settings-heading">{t('Colour plate')}</h3>
        <div className="palette-options" role="radiogroup" aria-label={t('Colour plate')}>
          <button
            type="button"
            role="radio"
            aria-checked={draft.palette === undefined}
            className="palette-option"
            onClick={() => set({ palette: undefined })}
          >
            <span
              className="palette-swatch"
              aria-hidden="true"
              style={{ '--plate-bg': preset[scheme].bg, '--plate-surface': preset[scheme].surface, '--plate-border': preset[scheme].border } as React.CSSProperties}
            />
            <span>{t("Style's own")}</span>
          </button>
          {THEME_PALETTES.map((palette) => {
            const sample = COLOR_PLATES[palette][scheme];
            return (
              <button
                key={palette}
                type="button"
                role="radio"
                aria-checked={draft.palette === palette}
                className="palette-option"
                onClick={() => set({ palette })}
              >
                <span
                  className="palette-swatch"
                  aria-hidden="true"
                  style={{ '--plate-bg': sample.bg, '--plate-surface': sample.surface, '--plate-border': sample.border } as React.CSSProperties}
                />
                <span>{PALETTE_NAMES[palette]()}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="settings-section">
        <h3 className="settings-heading">{t('Accent')}</h3>
        <div className="accent-row" role="radiogroup" aria-label={t('Accent colour')}>
          <button
            type="button"
            role="radio"
            aria-checked={draft.accent === undefined}
            className="accent-swatch accent-own"
            title={t("The style's own: {color}", { color: preset.accent })}
            aria-label={t("The style's own accent")}
            style={{ '--swatch': preset.accent } as React.CSSProperties}
            onClick={() => set({ accent: undefined })}
          >
            <span>{t('Style')}</span>
          </button>
          {ACCENTS.map((accent) => (
            <button
              key={accent}
              type="button"
              role="radio"
              aria-checked={draft.accent === accent}
              className="accent-swatch"
              aria-label={t('Accent {color}', { color: accent })}
              title={accent}
              style={{ '--swatch': accent } as React.CSSProperties}
              onClick={() => set({ accent })}
            />
          ))}
          <label className="accent-custom" title={t('Any colour')}>
            <input
              id={ids.accent}
              type="color"
              aria-label={t('Custom accent colour')}
              value={draft.accent ?? preset.accent}
              onChange={(event) => set({ accent: event.target.value.toLowerCase() })}
            />
          </label>
        </div>
        {(draft.style !== 'clean' || draft.palette !== undefined) && draft.accent !== undefined && tokens.accent !== draft.accent && (
          <p className="field-hint">
            {tx('Text in the accent uses a {shade}, so that it stays readable.', {
              shade: (
                <span className="accent-shown" style={{ color: tokens.accent }}>
                  {t('deeper shade')}
                </span>
              ),
            })}
          </p>
        )}
      </section>

      <section className="settings-section">
        <h3 className="settings-heading">{t('Font')}</h3>
        <div className="segmented segmented-wrap" role="radiogroup" aria-label={t('Font')}>
            <label>
              <input type="radio" name="font" checked={draft.font === undefined} onChange={() => set({ font: undefined })} />
              <span>{t("Style's own")}</span>
            </label>
            {FONTS.map((font) => (
              <label key={font.value}>
                <input type="radio" name="font" checked={draft.font === font.value} onChange={() => set({ font: font.value })} />
                <span style={{ fontFamily: FONT_STACKS[font.value] }}>{font.label()}</span>
              </label>
            ))}
        </div>
      </section>

      <section className="settings-section settings-pair">
        <div>
          <h3 className="settings-heading">{t('Text size')}</h3>
          <div className="segmented" role="radiogroup" aria-label={t('Text size')}>
            {SIZES.map((size) => (
              <label key={size.value} title={size.name()}>
                <input type="radio" name="font-size" aria-label={size.name()} checked={draft.fontSize === size.value} onChange={() => set({ fontSize: size.value })} />
                <span className="size-label" style={{ fontSize: size.shown }}>
                  {size.label}
                </span>
              </label>
            ))}
          </div>
        </div>
        <div>
          <h3 className="settings-heading">{t('Spacing')}</h3>
          <div className="segmented" role="radiogroup" aria-label={t('Spacing')}>
            {(['comfortable', 'compact'] as const).map((density) => (
              <label key={density}>
                <input type="radio" name="density" checked={draft.density === density} onChange={() => set({ density })} />
                <span>{density === 'comfortable' ? t('Comfortable') : t('Compact')}</span>
              </label>
            ))}
          </div>
        </div>
      </section>

      <section className="settings-section">
        <div>
          <h3 className="settings-heading">
            <label htmlFor={ids.radius}>{t('Corners')}</label>
            {/* i18n-ignore: a unit, the same in both languages. */}
            <span className="settings-value">{formatNumber(draft.radius ?? preset.radius)} px</span>
          </h3>
          <div className="range-row">
            <input
              id={ids.radius}
              type="range"
              min={0}
              max={24}
              step={1}
              value={draft.radius ?? preset.radius}
              onChange={(event) => set({ radius: Number(event.target.value) })}
            />
            <button type="button" className="button button-small" disabled={draft.radius === undefined} onClick={() => set({ radius: undefined })}>
              {t("Style's own")}
            </button>
          </div>
        </div>
      </section>

      <section className="settings-section">
        <h3 className="settings-heading">{t('Background')}</h3>
        <BackgroundPicker draft={draft} scheme={scheme} state={state} client={client} onChange={(next) => set({ background: next })} />
        {background.kind !== 'none' && (
          <div className="settings-pair">
            <div>
              <h4 className="settings-subheading">
                <label htmlFor={ids.dim}>{t('Dim')}</label>
                <span className="settings-value">{percent(background.dim ?? 0)}</span>
              </h4>
              <input
                id={ids.dim}
                type="range"
                min={0}
                max={BACKGROUND_DIM_MAX}
                step={0.05}
                value={background.dim ?? 0}
                onChange={(event) => set({ background: { ...background, dim: Number(event.target.value) } })}
              />
            </div>
            <div>
              <h4 className="settings-subheading">
                <label htmlFor={ids.blur}>{t('Blur')}</label>
                {/* i18n-ignore: a unit, the same in both languages. */}
                <span className="settings-value">{formatNumber(background.blur ?? 0)} px</span>
              </h4>
              <input
                id={ids.blur}
                type="range"
                min={0}
                max={BACKGROUND_BLUR_MAX}
                step={1}
                value={background.blur ?? 0}
                onChange={(event) => set({ background: { ...background, blur: Number(event.target.value) } })}
              />
            </div>
          </div>
        )}
        <div>
          <h4 className="settings-subheading">
            <label htmlFor={ids.opacity}>{t('Tiles')}</label>
            <span className="settings-value">{draft.tileOpacity >= 1 ? t('Solid') : percent(draft.tileOpacity)}</span>
          </h4>
          <input
            id={ids.opacity}
            type="range"
            min={TILE_OPACITY_MIN}
            max={1}
            step={0.05}
            value={draft.tileOpacity}
            disabled={background.kind === 'none'}
            onChange={(event) => set({ tileOpacity: Number(event.target.value) })}
          />
          <p className="field-hint">
            {background.kind === 'none'
              ? t('With a background, tiles can let it show through.')
              : t('Below solid, tiles let the background through, blurred, and their text stays readable.')}
          </p>
        </div>
      </section>

      <footer className="settings-reset">
        <button type="button" className="button" onClick={() => change({ ...DEFAULT_THEME })}>
          {t('Back to the defaults')}
        </button>
        <span className="field-hint">{t('Calm, light, the Mist gradient and a stone-grey accent. Your picture stays until you remove it.')}</span>
      </footer>
    </fieldset>
  );
}

/** A small board drawn in a style's own colours. */
function StyleCard({ style, selected, theme, onPick }: { style: ThemeStyle; selected: boolean; theme: ThemeFile; onPick: () => void }) {
  const sample: ThemeFile = { ...theme, style, palette: undefined, accent: undefined, radius: undefined, font: undefined, background: { kind: 'none' }, tileOpacity: 1 };
  const look = drawnTheme(sample, themeScheme(sample, prefersDark()) === 'dark');
  const radius = Math.max(2, Math.round(look.radius / 2.5));
  const tile: React.CSSProperties = {
    background: look.surface,
    borderRadius: radius,
    // i18n-ignore: CSS.
    border: style === 'soft' ? '1px solid transparent' : `1px solid ${look.border}`,
    boxShadow: look.glow !== 'none' ? look.glow : look.shadow,
  };
  const name = STYLE_TEXT[style].name();
  const text = STYLE_TEXT[style].text();
  return (
    <button type="button" role="radio" aria-checked={selected} className="style-card" onClick={onPick} aria-label={t('{style}: {text}', { style: name, text })}>
      <span className="style-sample" style={{ background: look.bg, fontFamily: look.font }} aria-hidden="true">
        <span className="style-tile" style={tile}>
          {/* i18n-ignore: a sample of the font, hidden from screen readers. */}
          <span className="style-word" style={{ color: look.muted }}>
            Aa
          </span>
          <span className="style-line" style={{ background: look.fg }} />
          <span className="style-line style-line-short" style={{ background: look.muted }} />
          <span className="style-chip" style={{ background: look.accent, boxShadow: look.glow !== 'none' ? `0 0 8px ${look.accent}` : undefined }} />
        </span>
        <span className="style-tile style-tile-small" style={tile}>
          <span className="style-dot" style={{ background: look.accent }} />
        </span>
      </span>
      <span className="style-name">
        {selected && <CheckIcon size={11} />}
        {name}
      </span>
      <span className="style-text">{text}</span>
    </button>
  );
}

interface BackgroundPickerProps {
  draft: ThemeFile;
  scheme: 'light' | 'dark';
  state: ClientState;
  client: BoardClient;
  onChange: (background: ThemeBackground) => void;
}

/** None, the gradient presets, or the user's own picture with upload and remove. */
function BackgroundPicker({ draft, scheme, state, client, onChange }: BackgroundPickerProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<'upload' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const background = draft.background;
  const picture = state.assets?.background ?? null;
  const keep = { ...(background.kind !== 'none' && background.dim !== undefined ? { dim: background.dim } : {}), ...(background.kind !== 'none' && background.blur !== undefined ? { blur: background.blur } : {}) };

  const upload = async (file: File) => {
    setBusy('upload');
    setError(null);
    try {
      await client.uploadBackground(file);
      onChange({ kind: 'image', ...keep });
    } catch (failure) {
      if (failure instanceof HubError && failure.code === 'unsupported_image') setError(t('Use a PNG, JPEG or WebP picture.'));
      else if (failure instanceof HubError && failure.status === 413) setError(errorSentence(failure));
      else setError(errorSentence(failure));
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const remove = async () => {
    setBusy('remove');
    setError(null);
    try {
      await client.removeBackground();
      if (background.kind === 'image') onChange({ kind: 'none' });
    } catch (failure) {
      setError(errorSentence(failure));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="background-picker">
      <div className="background-options" role="radiogroup" aria-label={t('Background')}>
        <button type="button" role="radio" aria-checked={background.kind === 'none'} className="background-option background-none" onClick={() => onChange({ kind: 'none' })}>
          <span className="background-swatch" aria-hidden="true" />
          <span>{t('None')}</span>
        </button>
        {GRADIENT_PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            role="radio"
            aria-checked={background.kind === 'gradient' && background.preset === preset}
            className="background-option"
            onClick={() => onChange({ kind: 'gradient', preset, ...keep })}
          >
            <span className="background-swatch" aria-hidden="true" style={{ background: GRADIENTS[preset][scheme] }} />
            <span>{GRADIENT_NAMES[preset]()}</span>
          </button>
        ))}
        <button
          type="button"
          role="radio"
          aria-checked={background.kind === 'image'}
          className="background-option"
          disabled={!picture}
          title={picture ? t('Your picture') : t('Upload a picture first')}
          onClick={() => onChange({ kind: 'image', ...keep })}
        >
          <span className="background-swatch background-picture" aria-hidden="true" style={picture ? { backgroundImage: `url(${JSON.stringify(picture.url)})` } : undefined}>
            {!picture && <ImageIcon size={16} />}
          </span>
          <span>{t('Your picture')}</span>
        </button>
      </div>
      <div className="background-actions">
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="sr-only"
          aria-label={t('Picture to upload')}
          tabIndex={-1}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void upload(file);
          }}
        />
        <button type="button" className="button button-small" disabled={busy !== null} onClick={() => fileRef.current?.click()}>
          {busy === 'upload' ? <SpinnerIcon size={12} /> : <ImageIcon size={12} />}
          {picture ? t('Replace picture') : t('Upload a picture')}
        </button>
        {picture && (
          <button type="button" className="button button-small button-danger" disabled={busy !== null} onClick={() => void remove()}>
            {busy === 'remove' ? <SpinnerIcon size={12} /> : <TrashIcon size={12} />}
            {t('Remove picture')}
          </button>
        )}
        <span className="field-hint">{t('PNG, JPEG or WebP, up to 5 MB. Only you see it; it never reaches a tile or a shared page.')}</span>
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

// --- Page ---------------------------------------------------------------------------------

const ABOUT_MAX = 160;

export function PageSettingsPanel({ state, client }: { state: ClientState; client: BoardClient }) {
  // What the user just chose shows at once, until the hub has answered.
  const [chosen, setChosen] = useState<Partial<NonNullable<ClientState['pageSettings']>>>({});
  const settings = state.pageSettings ? { ...state.pageSettings, ...chosen } : null;
  const [about, setAbout] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ids = { about: useId() };
  useEffect(() => {
    void client.loadPageSettings();
  }, [client]);
  if (!settings) return <p className="share-hint settings-body">{t('Loading…')}</p>;
  const shown = about ?? settings.about;
  const picture = state.board?.theme.background.kind === 'image';
  const save = async (key: string, patch: Parameters<BoardClient['savePageSettings']>[0]) => {
    setBusy(key);
    setError(null);
    if (key !== 'about') setChosen(patch);
    try {
      await client.savePageSettings(patch);
      if (key === 'about') setAbout(null);
    } catch (failure) {
      setError(errorSentence(failure));
    } finally {
      setChosen({});
      setBusy(null);
    }
  };
  const address = settings.url.replace(/^https?:\/\//, '');
  return (
    <div className="settings-body page-settings">
      {settings.unavailable ? (
        <p className="dialog-notice" role="status">
          {tx('Your handle, {address}, is a path of this board, so your account cannot have a page there. Everything else works as before.', { address: <code>{address}</code> })}
        </p>
      ) : (
        <section className="settings-section">
          <label className="page-switch">
            <span className="switch">
              <input
                type="checkbox"
                aria-label={t('Show my page')}
                checked={settings.enabled}
                disabled={busy !== null}
                onChange={(event) => void save('enabled', { enabled: event.target.checked })}
              />
              <span />
            </span>
            <span className="page-switch-text">
              <span className="page-switch-name">{t('Show my page')}</span>
              <span className="field-hint">
                {settings.enabled
                  ? tx('On at {address}. Your handle and your name are public.', {
                      address: (
                        <a
                          href={settings.url}
                          onClick={(event) => {
                            event.preventDefault();
                            loadPage(settings.url);
                          }}
                        >
                          {address}
                        </a>
                      ),
                    })
                  : t('Off. Switching it on makes your handle and your name public.')}
              </span>
            </span>
          </label>
          <p className="field-hint">
            {t('Who sees what is decided per tile, in its share dialog: tiles “On my page” for everyone, and more for the people on your lists who are signed in.')}
          </p>
        </section>
      )}

      <section className="settings-section">
        <h3 className="settings-heading">
          <label htmlFor={ids.about}>{t('A line about you')}</label>
          <span className="settings-value">
            {[...shown].length}/{ABOUT_MAX}
          </span>
        </h3>
        <form
          className="page-about"
          onSubmit={(event) => {
            event.preventDefault();
            void save('about', { about: shown });
          }}
        >
          <input
            id={ids.about}
            className="input"
            maxLength={ABOUT_MAX}
            placeholder={t('Shown under your name')}
            value={shown}
            onChange={(event) => setAbout(event.target.value)}
          />
          <button type="submit" className="button" disabled={busy !== null || about === null || about === settings.about}>
            {busy === 'about' ? <SpinnerIcon size={12} /> : <CheckIcon size={12} />}
            {t('Save')}
          </button>
        </form>
      </section>

      <section className="settings-section page-options">
        <PageOption
          label={t('Search engines may index it')}
          hint={t('Off: the page asks search engines to stay away.')}
          checked={settings.indexing}
          disabled={busy !== null}
          onChange={(on) => void save('indexing', { indexing: on })}
        />
        <PageOption
          label={t('Show my background picture')}
          hint={picture ? t('Otherwise the page shows your look without the picture.') : t('Your look has no picture now; a gradient is always shown.')}
          checked={settings.background}
          disabled={busy !== null}
          onChange={(on) => void save('background', { background: on })}
        />
        {settings.explore && (
          <PageOption
            label={t('List it on Explore')}
            hint={t('Explore lists the pages of this server whose owners chose so.')}
            checked={settings.listed}
            disabled={busy !== null}
            onChange={(on) => void save('listed', { listed: on })}
          />
        )}
      </section>

      {settings.enabled && (
        <div className="page-actions">
          <button type="button" className="button" onClick={() => loadPage(settings.url)}>
            <ExternalIcon size={13} /> {t('Open your page')}
          </button>
          <button type="button" className="button" onClick={() => loadPage('/?arrange=page')}>
            {t('Arrange the page')}
          </button>
        </div>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function PageOption({ label, hint, checked, disabled, onChange }: { label: string; hint: string; checked: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="page-switch">
      <span className="switch">
        <input type="checkbox" aria-label={label} checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
        <span />
      </span>
      <span className="page-switch-text">
        <span className="page-switch-name">{label}</span>
        <span className="field-hint">{hint}</span>
      </span>
    </label>
  );
}

// --- Agent --------------------------------------------------------------------------------

const KIND_NAMES: Record<RunKind, { name: () => string; text: () => string }> = {
  builder: { name: () => t('Builder'), text: () => t('Changes tiles, layout and look') },
  assistant: { name: () => t('Assistant'), text: () => t('Answers about your data and day') },
  routine: { name: () => t('Routines'), text: () => t('Run by themselves on a schedule') },
};

export function AgentSettings({ state, client, focus = null }: { state: ClientState; client: BoardClient; focus?: 'internet' | null }) {
  const agents = state.agents;
  const installed = AGENT_NAMES.filter((name) => agents?.agents[name]?.installed);
  // The form shows the agent that answers the chat, also when that becomes known or changes, until
  // the person picks one here. While a model name typed in a row is not stored, the form stays on
  // that row's agent, so a change of the active agent elsewhere does not take the typing away.
  const [picked, setPicked] = useState<AgentName | null>(null);
  const [held, setHeld] = useState<AgentName | null>(null);
  const typing = useRef(new Set<RunKind>());
  const onTyping = useCallback((rowAgent: AgentName, kind: RunKind, typed: boolean) => {
    if (typed) typing.current.add(kind);
    else typing.current.delete(kind);
    setHeld(typing.current.size > 0 ? rowAgent : null);
  }, []);
  const agent = picked ?? held ?? agents?.active ?? installed[0] ?? 'claude';
  const models = state.models;

  useEffect(() => {
    void client.loadModels();
  }, [client]);

  if (!models) return <p className="share-hint settings-body">{t('Loading…')}</p>;
  const choices = models.choices[agent];
  const listId = `models-${agent}`;
  return (
    <div className="settings-body">
      <p className="dialog-notice settings-allowance">
        {t("A larger model and a higher thinking level use more of your plan's allowance. Routines run often and by themselves: they are the place to save.")}
      </p>
      {(installed.length > 1 || (agents?.active && !installed.includes(agents.active))) && (
        <label className="field settings-agent">
          <span className="field-label">{t('For')}</span>
          <select className="input" value={agent} onChange={(event) => setPicked(event.target.value as AgentName)}>
            {(installed.length > 0 ? installed : AGENT_NAMES).map((name) => (
              <option key={name} value={name}>
                {agents?.active === name ? t('{agent} (answers the chat)', { agent: AGENT_LABELS[name] }) : AGENT_LABELS[name]}
              </option>
            ))}
          </select>
        </label>
      )}
      <datalist id={listId}>
        {choices.models.map((model) => (
          <option key={model} value={model} />
        ))}
      </datalist>
      <ul className="model-rows" aria-label={t('Models of {agent}', { agent: AGENT_LABELS[agent] })}>
        {/* Without the builder (switched off by an administrator), no row for it. */}
        {RUN_KINDS.filter((kind) => !(state.noBuilder && kind === 'builder')).map((kind) => (
          <ModelRow key={`${agent}:${kind}`} agent={agent} kind={kind} models={models} listId={listId} client={client} onTyping={onTyping} />
        ))}
      </ul>
      <p className="field-hint">
        {tx('In a chat, {model} and {effort} change the setting of that conversation, and {help} lists the commands.', {
          model: <code>{'/model'}</code>,
          effort: <code>{'/effort'}</code>,
          help: <code>{'/help'}</code>,
        })}
      </p>
      <InternetChoice state={state} client={client} focus={focus === 'internet'} />
    </div>
  );
}

// --- How much internet a run has ----------------------------------------------------------

const INTERNET_KIND_NAMES: Record<InternetKind, () => string> = { assistant: () => t('Assistant'), routine: () => t('Routines') };

/** What the levels mean for one agent in particular, when the agent answering the chat is it. */
const INTERNET_AGENT_NOTES: Partial<Record<AgentName, () => string>> = {
  copilot: () => t('GitHub Copilot CLI searches with GitHub’s own search, which GitHub offers it only while it is signed in with a GitHub account.'),
};


/**
 * The level for the assistant and for routines, each with the sentence of what a run that was
 * steered could do with it; the list of sites when a level uses it or it has names; and what stays
 * true at every level.
 */
function InternetChoice({ state, client, focus = false }: { state: ClientState; client: BoardClient; focus?: boolean }) {
  const models = state.models;
  const sectionRef = useRef<HTMLElement>(null);
  const shown = models !== null;
  // Opened from a run that did not start for its level of internet: the choice is what to look at,
  // once the dialog is open and while what is above it still grows.
  useReveal(sectionRef, focus && shown);
  const [status, setStatus] = useState<{ kind: InternetKind; text: string; error: boolean } | null>(null);
  // The level just chosen shows at once, before the hub has answered; a refusal puts it back.
  const [chosen, setChosen] = useState<Partial<Record<InternetKind, InternetLevel>>>({});
  if (!models) return null;
  const internet = { ...models.internet, ...chosen };
  // What the workspace really does: the active agent's runner says which levels it can give.
  const active = state.agents?.active ?? null;
  const info = active ? state.agents?.agents[active] : undefined;
  const given = info ? info.internetLevels : undefined;
  const cannot = (level: InternetLevel) => (active && given ? cannotText(AGENT_LABELS[active], level, given) : null);
  // A level the agent gives less of is a note; one at which its runs do not start, a warning.
  const fit = (level: InternetLevel) => (given ? internetFit(level, given)?.kind : undefined);
  // A routine of its own at `sites` uses the list too.
  const routineSites = (state.routines?.routines ?? []).some((r) => r.internet === 'sites');
  const showSites = internet.assistant === 'sites' || internet.routine === 'sites' || routineSites || internet.sites.length > 0;

  const choose = async (kind: InternetKind, level: InternetLevel) => {
    setChosen((c) => ({ ...c, [kind]: level }));
    setStatus(null);
    try {
      await client.setInternet({ [kind]: level });
      setStatus({ kind, text: t('Saved.'), error: false });
    } catch (failure) {
      setStatus({ kind, text: errorSentence(failure), error: true });
    } finally {
      setChosen(({ [kind]: _, ...rest }) => rest);
    }
  };

  return (
    <section ref={sectionRef} className="settings-section internet" aria-labelledby="internet-title" data-testid="internet-settings">
      <h3 className="settings-heading" id="internet-title">
        {t('Internet')}
      </h3>
      <p className="field-hint">
        {state.noBuilder
          ? tx('How much of the web the assistant and routines may use. The commands of an assistant or routine run have no network at any level. In the assistant’s chat, {web} changes its level.', {
              web: <code>{'/web'}</code>,
            })
          : tx(
              'How much of the web the assistant and routines may use. The builder always has the internet, and the commands of an assistant or routine run have no network at any level. In the assistant’s chat, {web} changes its level.',
              { web: <code>{'/web'}</code> },
            )}
      </p>
      {active && INTERNET_AGENT_NOTES[active] && (
        <p className="field-hint" data-testid="internet-agent-note">
          {INTERNET_AGENT_NOTES[active]()}
        </p>
      )}
      <div className="internet-kinds">
        {INTERNET_KINDS.map((kind) => (
          <fieldset key={kind} className="internet-kind" data-kind={kind}>
            <legend className="model-name">
              {INTERNET_KIND_NAMES[kind]()}
            </legend>
            <div className="internet-levels" role="radiogroup" aria-label={t('Internet for {kind}', { kind: INTERNET_KIND_NAMES[kind]() })}>
              {INTERNET_LEVELS.map((level) => (
                <label
                  key={level}
                  className="internet-level"
                  data-level={level}
                  data-checked={internet[kind] === level ? '' : undefined}
                  data-cannot={cannot(level) ? '' : undefined}
                  data-fit={fit(level)}
                >
                  <input type="radio" name={`internet-${kind}`} value={level} checked={internet[kind] === level} onChange={() => void choose(kind, level)} />
                  <span className="internet-level-text">
                    <span className="internet-level-name">
                      {levelName(level)}
                      {models.internetDefaults[kind] === level && <span className="internet-default">{t('default')}</span>}
                    </span>
                    <span className="internet-level-meaning">{levelText(level)}</span>
                    {/* Still a choice: the user may switch to an agent that can give it. */}
                    {cannot(level) && (
                      <span className="internet-level-cannot" data-fit={fit(level)}>
                        {cannot(level)}
                      </span>
                    )}
                  </span>
                </label>
              ))}
            </div>
            {status?.kind === kind && (
              <p className="model-status" role={status.error ? 'alert' : 'status'} data-error={status.error ? '' : undefined}>
                {status.text}
              </p>
            )}
          </fieldset>
        ))}
      </div>
      {showSites && <SiteList sites={internet.sites} client={client} used={internet.assistant === 'sites' || internet.routine === 'sites' || routineSites} />}
      <p className="internet-strangers" data-testid="internet-strangers">
        <WarningIcon size={13} />
        <span>
          {t('Text from the web is text from strangers, and a run that reads it can be steered by it. The level decides what such a run could send out, not whether it can be steered.')}
        </span>
      </p>
    </section>
  );
}

/** The sites of the level `sites`: host names, a leading `*.` for a host and its subdomains. */
function SiteList({ sites, client, used }: { sites: string[]; client: BoardClient; used: boolean }) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const full = sites.length >= INTERNET_SITES_MAX;

  const save = async (next: string[]) => {
    setBusy(true);
    setError(null);
    try {
      await client.setInternet({ sites: next });
      return true;
    } catch (failure) {
      setError(errorSentence(failure));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const add = async () => {
    // The hub checks the name strictly; the page only takes away what a name never has.
    const site = draft.trim().toLowerCase();
    if (!site) return;
    if (sites.includes(site)) {
      setDraft('');
      return;
    }
    if (await save([...sites, site])) setDraft('');
  };

  return (
    <div className="internet-sites" data-testid="internet-sites">
      <p className="field-label">{t('Your sites')}</p>
      <p className="field-hint">
        {tx('For “{level}”. A name such as {host} is that host only; {wildcard} is the host and its subdomains. At most {max}.', {
          level: levelName('sites'),
          host: <code>{'example.org'}</code>,
          wildcard: <code>{'*.example.org'}</code>,
          max: INTERNET_SITES_MAX,
        })}
        {used && sites.length === 0 ? ` ${t('The list is empty: until you add a site, a run at this level can only search.')}` : ''}
        {!used ? ` ${t('No level uses the list now.')}` : ''}
      </p>
      {sites.length > 0 && (
        <ul className="internet-site-list" aria-label={t('Your sites')}>
          {sites.map((site) => (
            <li key={site} className="internet-site">
              <code>{site}</code>
              <button type="button" className="icon-button" aria-label={t('Remove {site}', { site })} disabled={busy} onClick={() => void save(sites.filter((s) => s !== site))}>
                <TrashIcon size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="internet-site-add"
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <input
          className="input"
          aria-label={t('Add a site')}
          // i18n-ignore: an example of a host name.
          placeholder="example.org"
          spellCheck={false}
          autoCapitalize="none"
          autoComplete="off"
          inputMode="url"
          maxLength={253}
          disabled={full}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            setError(null);
          }}
        />
        <button type="submit" className="button" disabled={busy || full || !draft.trim()}>
          {busy ? <SpinnerIcon size={13} /> : <PlusIcon size={13} />}
          {t('Add')}
        </button>
      </form>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function ModelRow({
  agent,
  kind,
  models,
  listId,
  client,
  onTyping,
}: {
  agent: AgentName;
  kind: RunKind;
  models: NonNullable<ClientState['models']>;
  listId: string;
  client: BoardClient;
  /** Told while the field holds a name that is not the stored one, and when it no longer does. */
  onTyping: (agent: AgentName, kind: RunKind, typed: boolean) => void;
}) {
  const setting = models.settings[agent][kind];
  const fallback = models.defaults[agent][kind];
  const efforts = models.choices[agent].efforts;
  const [model, setModel] = useState(setting.model ?? '');
  const [effort, setEffort] = useState(setting.effort ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // What was last asked for: a change to one field must not send the other as it was before the
  // previous change came back.
  const wanted = useRef<{ model: string | null; effort: string | null }>({ model: setting.model, effort: setting.effort });
  const label = AGENT_LABELS[agent];
  useEffect(() => {
    setModel(setting.model ?? '');
    setEffort(setting.effort ?? '');
    wanted.current = { model: setting.model, effort: setting.effort };
  }, [setting.model, setting.effort]);
  const typed = (model.trim() || null) !== setting.model;
  useEffect(() => {
    if (!typed) return;
    onTyping(agent, kind, true);
    return () => onTyping(agent, kind, false);
  }, [typed, agent, kind, onTyping]);

  const save = async (patch: Partial<{ model: string | null; effort: string | null }>) => {
    const next = { ...wanted.current, ...patch };
    wanted.current = next;
    setError(null);
    setSaved(false);
    try {
      await client.setModel(agent, kind, next);
      setSaved(true);
    } catch (failure) {
      setError(errorSentence(failure));
    }
  };
  const commitModel = () => {
    const value = model.trim();
    if ((value || null) === wanted.current.model) return;
    // The same rule for a model's name as the hub and the runner keep.
    const problem = value ? modelNameProblem(agent, value) : null;
    if (problem) {
      setError(
        problem === 'slash'
          ? agent === 'codex'
            ? t('Codex takes a "/" only for its local models: ollama/<model> or lmstudio/<model>.')
            : t('{agent} takes a model name without "/".', { agent: label })
          : problem === 'provider'
            ? t('OpenCode takes a model as provider/model, such as openrouter/anthropic/claude-sonnet-4.')
            : t('A model name has letters, digits, ".", "_", ":", "-", "[" and "]", at most {max}, and "/" only between a provider and its model.', { max: MODEL_NAME_MAX }),
      );
      return;
    }
    void save({ model: value || null });
  };

  const defaultModel = fallback.model ? t('default: {model}', { model: fallback.model }) : t("default: {agent}'s own", { agent: label });
  const kindName = KIND_NAMES[kind].name();
  // What the row says while nothing is set: the defaults, the model's and, where there is one, the thinking level's.
  const defaults = fallback.model
    ? efforts.length > 0
      ? t("Uses the defaults: {model}, {agent}'s own thinking level.", { model: fallback.model, agent: label })
      : t('Uses the defaults: {model}.', { model: fallback.model })
    : efforts.length > 0
      ? t("Uses the defaults: {agent}'s own model, {agent}'s own thinking level.", { agent: label })
      : t("Uses the defaults: {agent}'s own model.", { agent: label });
  return (
    <li className="model-row" data-kind={kind}>
      <div className="model-kind">
        <p className="model-name">{kindName}</p>
        <p className="model-text">{KIND_NAMES[kind].text()}</p>
      </div>
      <label className="model-field">
        <span className="field-label">{t('Model')}</span>
        <input
          className="input"
          list={listId}
          aria-label={t('Model for {kind}', { kind: kindName })}
          placeholder={defaultModel}
          spellCheck={false}
          autoCapitalize="none"
          maxLength={MODEL_NAME_MAX}
          value={model}
          onChange={(event) => {
            setModel(event.target.value);
            setSaved(false);
          }}
          onBlur={commitModel}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              commitModel();
            }
          }}
        />
      </label>
      {efforts.length > 0 && (
        <label className="model-field">
          <span className="field-label">{t('Thinking')}</span>
          <select
            className="input"
            aria-label={t('Thinking level for {kind}', { kind: kindName })}
            value={effort}
            onChange={(event) => {
              setEffort(event.target.value);
              void save({ effort: event.target.value || null });
            }}
          >
            <option value="">{fallback.effort ? t('Default: {effort}', { effort: fallback.effort }) : t('Default')}</option>
            {efforts.map((level) => (
              <option key={level} value={level}>
                {level}
              </option>
            ))}
          </select>
        </label>
      )}
      <p className="model-status" role={error ? 'alert' : 'status'} data-error={error ? '' : undefined}>
        {error ?? (saved ? t('Saved.') : setting.model === null && setting.effort === null ? defaults : '')}
      </p>
    </li>
  );
}
