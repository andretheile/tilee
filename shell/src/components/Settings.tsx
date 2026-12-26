// Server mode: the contents of the settings' own entries (the window is SettingsWindow.tsx). "Look" changes theme.json: the board
// shows every change at once, and the theme goes to the workspace 600 ms after the last one, where
// the runner commits it, so it is part of the history. "Models and internet" chooses the model and thinking level
// for the builder, the assistant and routines, and how much internet the assistant and routines have
// with the list of sites; those live in the hub. "Secrets" holds the keys and
// tokens that widgets' scripts need, which live in the workspace only (workbench/KeysSettings.tsx).

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  AGENT_SERVICES,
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
  STYLE_LOOKS,
  presetAccent,
  presetOf,
  THEME_PALETTES,
  themeScheme,
  TILE_OPACITY_MIN,
  type AgentName,
  type GradientPreset,
  type InternetKind,
  type InternetLevel,
  type LookSetting,
  type OwnLook,
  type RunKind,
  type ThemeBackground,
  type ThemeFile,
  type ThemeFont,
  type ThemeFontSize,
  type ThemePalette,
  variantsOf,
} from '../shared/index.ts';
import { useAction } from '../action.ts';
import { canReach, chosenTheme, editWaits, errorSentence, HubError, type BoardClient, type ClientState } from '../client.ts';
import { loadPage, navigate, prefersDark, revealNextLook, useReveal } from '../hooks.ts';
import { formatNumber, t, tx } from '../i18n/index.ts';
import { chooseLite, lite } from '../lite.ts';
import { LookForOthers } from '../parts/look-for-others.ts';
import { kept, useKept } from '../server/index.ts';
import { isAdjusted, layoutOf, lookStyle, tidyTheme, unadjusted, withLayout, withLook, withoutLook, withStyle, withVariant } from '../theme-file.ts';
import { canStayAwake, chooseWall, keepNight, readNight, type Night } from '../wall.ts';
import { LoadingRows } from './Skeleton.tsx';
import { screenHint } from './Wall.tsx';
import { cannotText, levelName } from '../internet.ts';
import { boardTitle } from '../tile-names.ts';
import { GRADIENTS } from './Backdrop.tsx';
import { Hint, WithHint } from './Hint.tsx';
import { CheckIcon, ExternalIcon, ImageIcon, PlugIcon, PlusIcon, SpinnerIcon, TrashIcon, WrenchIcon } from './icons.tsx';
import { LookCards, lookText, OwnLookCards, ownLookTitle, PatternCards, VariantCards } from './StylePicker.tsx';
import { SwitchRow } from './SwitchRow.tsx';
import { WaitingForWorkspace } from './Waking.tsx';
import { useUnsaved } from './settings-foot.tsx';

/** The look is sent this long after the last change. */
const SEND_AFTER_MS = 600;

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
 * The settings' Look. The drawing and the wall mode are not part of the look, which the workspace
 * keeps: they are this browser's, last here, outside the look's fields, and work while the workspace
 * is offline. The language and the board's history are entries of their own. Whether the workspace may
 * sleep stands with the workspace, in the Agents view.
 */
export function LookEntry({ state, client }: { state: ClientState; client: BoardClient }) {
  return (
    <div className="settings-body">
      <LookSettings state={state} client={client} />
      <DrawingChoice />
      <WallChoice />
    </div>
  );
}

/** "Drawing": full, or lite for slow devices (lite.ts), in this browser only. Choosing loads the page again. */
function DrawingChoice() {
  const name = useId();
  return (
    <section className="settings-section" data-testid="drawing-choice">
      <WithHint
        about={t('Drawing')}
        hint={t('Lite leaves out the background, blur, shadows and animations, and loads a tile only when it comes into view, for slow devices. Kept in this browser.')}
      >
        <h3 className="settings-heading">{t('Drawing')}</h3>
      </WithHint>
      <div className="segmented" role="radiogroup" aria-label={t('Drawing')}>
        {([false, true] as const).map((on) => (
          <label key={String(on)}>
            <input type="radio" name={name} checked={lite === on} onChange={() => chooseLite(on)} />
            <span>{on ? t('Lite') : t('Full')}</span>
          </label>
        ))}
      </div>
    </section>
  );
}

/**
 * The wall mode (wall.ts), in this browser only: when it is black, and the button that starts it. A
 * button, not a switch: on a wall there are no settings, and its way out is on the wall itself.
 */
function WallChoice() {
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

/**
 * Whether the account's workspace sleeps while nobody uses it, what that
 * means, and the account's own switch (PATCH /api/account). Shown only where the server can put this
 * workspace to sleep (`sleep.possible`); elsewhere, and on a server without sleeping, nothing. In the
 * Agents view, the workspace's entry, where it works while the workspace is away: the hub keeps it.
 */
export function SleepChoice({ state, client, className }: { state: ClientState; client: BoardClient; className?: string }) {
  const sleep = state.board?.workspace?.sleep;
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
    <section className={className ? `settings-section ${className}` : 'settings-section'} aria-label={t('Sleeping')} data-testid="sleep-choice" data-on={on ? '' : undefined}>
      {/* Not disabled while it saves, which would take the focus from a keyboard; a change meanwhile waits for the answer. */}
      <SwitchRow
        label={t('Let your AI sleep')}
        hint={t('Your AI sleeps while nobody uses it, and wakes when you open your board or something is due, such as a routine. Waking takes a few seconds.')}
        checked={on}
        busy={saving !== null}
        onChange={(next) => {
          if (saving === null) void change(next);
        }}
      />
      {failed && (
        <p className="field-hint" role="alert">
          {t('Your choice could not be saved. Try again in a moment.')}
        </p>
      )}
    </section>
  );
}

// --- Look ---------------------------------------------------------------------------------

function LookSettings({ state, client }: { state: ClientState; client: BoardClient }) {
  const board = state.board;
  // The look wakes a sleeping workspace, or saves directly on the hub.
  const online = canReach(board?.workspace) || state.workspaceMode === 'hub';
  // A look is chosen here, so one that the person is only trying (TryLook.tsx) goes back as the settings
  // open, and what they show and send is the look the board has.
  const [draft, setDraft] = useState<ThemeFile>(() => tidyTheme(chosenTheme(client.getState()) ?? DEFAULT_THEME));
  useEffect(() => client.tryLook(null), [client]);
  const latest = useRef(draft);
  const timer = useRef<number | undefined>(undefined);
  const dirty = useRef(false);

  const save = (theme: ThemeFile): Promise<void> => {
    window.clearTimeout(timer.current);
    dirty.current = false;
    return client.saveTheme(theme);
  };

  /** Shows the change at once (the person's own: the only one that plays the reveal); sends it a moment after the last one. */
  const change = (next: ThemeFile) => {
    const theme = tidyTheme(next);
    latest.current = theme;
    setDraft(theme);
    revealNextLook();
    client.previewTheme(theme);
    dirty.current = true;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void save(theme), SEND_AFTER_MS);
  };
  const set = (patch: Partial<ThemeFile>) => change({ ...latest.current, ...patch });

  /** Removes a look of the person's own. The hub takes it off a board that wears it, so nothing is sent for that here. */
  const remove = async ({ name }: OwnLook) => {
    // A change that still waits goes first: it may name this look.
    if (dirty.current) await save(latest.current);
    await client.removeLook(name);
    if (latest.current.look !== name) return;
    latest.current = withoutLook(latest.current);
    setDraft(latest.current);
  };

  /** The builder's chat on the board, with the beginning of the request in its input. */
  const askForLook = () => {
    client.tellBuilder(t('Make me a look for my board: '));
    navigate('/');
  };

  // Closing sends what is still waiting, or drops a preview that was never changed.
  useEffect(
    () => () => {
      if (dirty.current) void save(latest.current);
      else client.previewTheme(null);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const scheme = themeScheme(draft, prefersDark());
  const preset = presetOf(draft);
  const look = STYLE_LOOKS[draft.style];
  const text = lookText(draft);
  const looks = board?.looks ?? [];
  const worn = looks.find(({ name }) => name === draft.look);
  // In a look whose accent is the second colour of its print, its own is the red it prints today in.
  const ownAccent = look.print ? preset[scheme].danger : presetAccent(draft, scheme);
  const background = draft.background;
  /** A setting the look brings itself is not offered. */
  const offers = (setting: LookSetting) => !look.own?.includes(setting);
  const layout = layoutOf(draft);
  const ids = { mode: useId(), accent: useId(), radius: useId(), dim: useId(), blur: useId(), opacity: useId(), adjust: useId(), today: useId(), chat: useId() };

  return (
    <fieldset className="settings-body" disabled={!online}>
      {!online && (
        <p className="dialog-notice" role="status">
          <PlugIcon size={13} /> {t('Your AI is offline, so the look cannot be changed now. Try again once it is back.')}
        </p>
      )}
      {online && editWaits(state, 'theme') && <WaitingForWorkspace />}

      <section className="settings-section">
        <WithHint about={t('Light or dark')} hint={draft.mode === 'auto' && preset.darkFirst && t('Neon is made for the dark, so Automatic shows it dark.')}>
          <h3 className="settings-heading">{t('Light or dark')}</h3>
        </WithHint>
        <div className="segmented" role="radiogroup" aria-label={t('Light or dark')}>
          {(['auto', 'light', 'dark'] as const).map((mode) => (
            <label key={mode}>
              <input type="radio" name={ids.mode} checked={draft.mode === mode} onChange={() => set({ mode })} />
              <span>{mode === 'auto' ? t('Automatic') : mode === 'light' ? t('Light') : t('Dark')}</span>
            </label>
          ))}
        </div>
      </section>

      <section className="settings-section">
        <h3 className="settings-heading">{t('Choose a look')}</h3>
        <LookCards theme={draft} label={t('Choose a look')} onPick={(style) => change(withStyle(latest.current, style))} />
      </section>

      {(looks.length > 0 || !state.noBuilder) && (
        <OwnLooks looks={looks} theme={draft} onPick={(look) => change(withLook(latest.current, look))} onRemove={remove} shares={board?.mode === 'server'} onBuilder={state.noBuilder ? undefined : askForLook} />
      )}

      {offers('background') && (
        <section className="settings-section">
          <h3 className="settings-heading">{t('Background')}</h3>
          <BackgroundPicker draft={draft} scheme={scheme} state={state} client={client} onChange={(next) => set({ background: next })} />
          {background.kind !== 'none' && (
            <div className="settings-pair settings-pair-wrap">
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
                  onChange={(event) => set({ tileOpacity: Number(event.target.value) })}
                />
              </div>
            </div>
          )}
        </section>
      )}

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
        {offers('density') && (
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
        )}
      </section>

      <details className="fold fold-plain look-adjust">
        <summary>{t('Adjust “{look}”', { look: worn ? ownLookTitle(worn) : text.name() })}</summary>
        <div className="fold-body">
          {!draft.look && variantsOf(lookStyle(draft)).length > 0 && (
            <section className="settings-section">
              <h4 className="settings-heading">{t('Version')}</h4>
              <VariantCards theme={draft} onPick={(variant) => change(withVariant(latest.current, variant))} />
            </section>
          )}

          {look.adjusts && (
            <section className="settings-section settings-pair">
              <div>
                <h4 className="settings-heading">{t('Today')}</h4>
                <div className="segmented" role="radiogroup" aria-label={t('Today')}>
                  {(['headline', 'card'] as const).map((today) => (
                    <label key={today}>
                      <input type="radio" name={ids.today} checked={layout.today === today} onChange={() => change(withLayout(latest.current, { today }))} />
                      <span>{today === 'headline' ? t('As a headline') : t('On a card')}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div>
                <WithHint about={t('Chat button')} hint={t('On a phone it is at the foot of the screen either way.')}>
                  <h4 className="settings-heading">{t('Chat button')}</h4>
                </WithHint>
                <div className="segmented" role="radiogroup" aria-label={t('Chat button')}>
                  {(['bar', 'float'] as const).map((chat) => (
                    <label key={chat}>
                      <input type="radio" name={ids.chat} checked={layout.chat === chat} onChange={() => change(withLayout(latest.current, { chat }))} />
                      <span>{chat === 'bar' ? t('At the top') : t('Floating')}</span>
                    </label>
                  ))}
                </div>
              </div>
            </section>
          )}

          {look.mosaic && (
            <section className="settings-section">
              <h4 className="settings-heading">{t('Pattern')}</h4>
              <PatternCards theme={draft} boardName={boardTitle(board?.board.title ?? '')} onPick={(pattern) => set({ pattern })} />
            </section>
          )}

          {offers('palette') && (
            <section className="settings-section">
              <h4 className="settings-heading">{t('Colour plate')}</h4>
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
                  <span>{t("From the look")}</span>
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
          )}

          {offers('accent') && (
            <section className="settings-section">
              <WithHint about={text.accent?.name() ?? t('Accent')} hint={text.accent?.hint()}>
                <h4 className="settings-heading">{text.accent?.name() ?? t('Accent')}</h4>
              </WithHint>
              <div className="accent-row" role="radiogroup" aria-label={t('Accent colour')}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={draft.accent === undefined}
                  className="accent-swatch accent-own"
                  title={t("The look's own: {color}", { color: ownAccent })}
                  aria-label={t("The look's own accent")}
                  style={{ '--swatch': ownAccent } as React.CSSProperties}
                  onClick={() => set({ accent: undefined })}
                >
                  <span>{t('Choose a look')}</span>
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
                    value={draft.accent ?? ownAccent}
                    onChange={(event) => set({ accent: event.target.value.toLowerCase() })}
                  />
                </label>
              </div>
            </section>
          )}

          {offers('font') && (
            <section className="settings-section">
              <h4 className="settings-heading">{t('Font')}</h4>
              <div className="segmented segmented-wrap" role="radiogroup" aria-label={t('Font')}>
                  <label>
                    <input type="radio" name="font" checked={draft.font === undefined} onChange={() => set({ font: undefined })} />
                    <span>{t("From the look")}</span>
                  </label>
                  {FONTS.map((font) => (
                    <label key={font.value}>
                      <input type="radio" name="font" checked={draft.font === font.value} onChange={() => set({ font: font.value })} />
                      <span style={{ fontFamily: FONT_STACKS[font.value] }}>{font.label()}</span>
                    </label>
                  ))}
              </div>
            </section>
          )}

          {offers('radius') && (
            <section className="settings-section">
              <div>
                <h4 className="settings-heading">
                  <label htmlFor={ids.radius}>{t('Corners')}</label>
                  {/* i18n-ignore: a unit, the same in both languages. */}
                  <span className="settings-value">{formatNumber(draft.radius ?? preset.radius)} px</span>
                </h4>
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
                    {t("From the look")}
                  </button>
                </div>
              </div>
            </section>
          )}

          <div>
            <button type="button" className="button button-small" disabled={!isAdjusted(draft)} onClick={() => change(unadjusted(latest.current))}>
              {t('Undo the adjustments')}
            </button>
          </div>
        </div>
      </details>

      <footer className="settings-reset">
        <button type="button" className="button" onClick={() => change({ ...DEFAULT_THEME })}>
          {t('Back to the defaults')}
        </button>
      </footer>
    </fieldset>
  );
}

interface OwnLooksProps {
  looks: readonly OwnLook[];
  theme: ThemeFile;
  onPick: (look: OwnLook) => void;
  onRemove: (look: OwnLook) => Promise<void>;
  /** They can be given to others here. */
  shares: boolean;
  /** Asks the builder for one; left out where there is no builder. */
  onBuilder?: () => void;
}

/** The looks of the person's own. Removing one asks first: the builder made it, and only the board's history has it then. */
function OwnLooks({ looks, theme, onPick, onRemove, shares, onBuilder }: OwnLooksProps) {
  const [shared, setShared] = useState<string | null>(null);
  const sharing = looks.find(({ name }) => name === shared);
  const [asked, setAsked] = useState<string | null>(null);
  const { busy, error, clear, run } = useAction();
  const look = looks.find(({ name }) => name === asked);
  const title = look && ownLookTitle(look);
  const ask = (name: string | null) => {
    clear();
    setAsked(name);
  };
  return (
    <section className="settings-section">
      <h3 className="settings-heading">{t('Your looks')}</h3>
      {looks.length > 0 ? (
        <OwnLookCards looks={looks} theme={theme} asked={look?.name} onPick={onPick} onShare={shares ? ({ name }) => setShared(name) : undefined} onRemove={({ name }) => ask(name)} />
      ) : (
        <p className="field-hint">{t('Say what your board should feel like, and the builder makes a look from it.')}</p>
      )}
      {look && title !== undefined && (
        <div key={look.name} className="secret-confirm" role="group" aria-label={t('Remove {title}', { title })}>
          <p>
            {theme.look === look.name
              ? t('Remove “{title}”? Your board then has the look {look}. History can bring yours back.', { title, look: lookText(theme).name() })
              : t('Remove “{title}”? History can bring it back.', { title })}
          </p>
          <button type="button" className="button button-small button-danger" autoFocus disabled={busy !== null} onClick={() => void run(() => onRemove(look))}>
            {busy ? <SpinnerIcon size={12} /> : null}
            {t('Remove')}
          </button>
          <button type="button" className="button button-small" disabled={busy !== null} onClick={() => ask(null)}>
            {t('Cancel')}
          </button>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
      {onBuilder && (
        <button type="button" className="button button-small" onClick={onBuilder}>
          <WrenchIcon size={13} /> {t('Make a look with the builder')}
        </button>
      )}
      {sharing && <LookForOthers look={sharing} onClose={() => setShared(null)} />}
    </section>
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
  const { busy, error, run } = useAction((failure) => (failure instanceof HubError && failure.code === 'unsupported_image' ? t('Use a PNG, JPEG or WebP picture.') : errorSentence(failure)));
  const background = draft.background;
  const picture = state.assets?.background ?? null;
  const keep = { ...(background.kind !== 'none' && background.dim !== undefined ? { dim: background.dim } : {}), ...(background.kind !== 'none' && background.blur !== undefined ? { blur: background.blur } : {}) };

  const upload = (file: File) =>
    run(async () => {
      try {
        await client.uploadBackground(file);
        onChange({ kind: 'image', ...keep });
      } finally {
        if (fileRef.current) fileRef.current.value = '';
      }
    }, 'upload');

  const remove = () =>
    run(async () => {
      await client.removeBackground();
      if (background.kind === 'image') onChange({ kind: 'none' });
    }, 'remove');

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
        <Hint about={t('Your picture')}>{t('PNG, JPEG or WebP, up to 5 MB. Only you see it; it never reaches a tile or a shared page.')}</Hint>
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
/** What is left of a field is said from here on: before, nobody has to count. */
const FEW_LEFT = 20;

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
  useUnsaved(busy !== 'about' && about !== null && about !== settings?.about);
  if (!settings) return <LoadingRows />;
  const shown = about ?? settings.about;
  const left = ABOUT_MAX - [...shown].length;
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
          <SwitchRow
            label={t('Show my page')}
            hint={t('Who sees what is decided per tile, in its share dialog: tiles “On my page” for everyone, and more for the people on your lists who are signed in.')}
            note={settings.enabled ? undefined : t('Your handle and your name become public.')}
            checked={settings.enabled}
            disabled={busy !== null}
            onChange={(on) => void save('enabled', { enabled: on })}
          />
          {settings.enabled && (
            <a
              className="page-address"
              href={settings.url}
              onClick={(event) => {
                event.preventDefault();
                loadPage(settings.url);
              }}
            >
              {address}
            </a>
          )}
        </section>
      )}

      <section className="settings-section">
        <h3 className="settings-heading">
          <label htmlFor={ids.about}>{t('A line about you')}</label>
          {left <= FEW_LEFT && <span className="settings-value">{t('{n} character left|{n} characters left', { n: left })}</span>}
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
        <SwitchRow label={t('Search engines may index it')} checked={settings.indexing} disabled={busy !== null} onChange={(on) => void save('indexing', { indexing: on })} />
        {picture && <SwitchRow label={t('Show my background picture')} checked={settings.background} disabled={busy !== null} onChange={(on) => void save('background', { background: on })} />}
        {settings.explore && (
          <SwitchRow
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

// --- Agent --------------------------------------------------------------------------------

const KIND_NAMES: Record<RunKind, () => string> = {
  builder: () => t('Builder'),
  assistant: () => t('Assistant'),
  routine: () => t('Routines'),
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

  if (!models) return <LoadingRows />;
  const choices = models.choices[agent];
  const listId = `models-${agent}`;
  return (
    <div className="settings-body">
      <WithHint
        about={t('Models')}
        hint={
          <>
            <p>{t("A larger model and a higher thinking level use more of your plan's allowance. Routines run often and by themselves: they are the place to save.")}</p>
            <p>
              {tx('In a chat, {model} and {effort} change the setting of that conversation, and {help} lists the commands.', {
                model: <code>{'/model'}</code>,
                effort: <code>{'/effort'}</code>,
                help: <code>{'/help'}</code>,
              })}
            </p>
          </>
        }
      >
        <h3 className="settings-heading">{t('Models')}</h3>
      </WithHint>
      {(installed.length > 1 || (agents?.active && !installed.includes(agents.active))) && (
        <label className="field settings-agent">
          <span className="field-label">{t('For')}</span>
          <select className="input" value={agent} onChange={(event) => setPicked(event.target.value as AgentName)}>
            {(installed.length > 0 ? installed : AGENT_NAMES).map((name) => (
              <option key={name} value={name}>
                {agents?.active === name ? t('{agent} (answers the chat)', { agent: AGENT_SERVICES[name] }) : AGENT_SERVICES[name]}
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
      <ul className="model-rows" aria-label={t('Models of {agent}', { agent: AGENT_SERVICES[agent] })}>
        {/* Without the builder (switched off by an administrator), no row for it. */}
        {RUN_KINDS.filter((kind) => !(state.noBuilder && kind === 'builder')).map((kind) => (
          <ModelRow key={`${agent}:${kind}`} agent={agent} kind={kind} models={models} listId={listId} client={client} onTyping={onTyping} />
        ))}
      </ul>
      <InternetChoice state={state} client={client} focus={focus === 'internet'} />
    </div>
  );
}

// --- How much internet a run has ----------------------------------------------------------

const INTERNET_KIND_NAMES: Record<InternetKind, () => string> = { assistant: () => t('Assistant'), routine: () => t('Routines') };

/** What the levels mean for one agent in particular, when the agent answering the chat is it. */
const INTERNET_AGENT_NOTES: Partial<Record<AgentName, () => string>> = {
  copilot: () => t('GitHub Copilot searches with GitHub’s own search, which GitHub offers it only while it is signed in with a GitHub account.'),
};


/**
 * The level for the assistant and for routines, and the list of sites when a level uses it or it has
 * names. What stays true at every level stands behind the title's "?".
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
  const { value: routines } = useKept(kept('GET /api/routines'));
  if (!models) return null;
  const internet = { ...models.internet, ...chosen };
  // What the workspace really does: the active agent's runner says which levels it can give.
  const active = state.agents?.active ?? null;
  const info = active ? state.agents?.agents[active] : undefined;
  const given = info ? info.internetLevels : undefined;
  const cannot = (level: InternetLevel) => (active && given ? cannotText(AGENT_SERVICES[active], level, given) : null);
  // A level the agent gives less of is a note; one at which its runs do not start, a warning.
  const fit = (level: InternetLevel) => (given ? internetFit(level, given)?.kind : undefined);
  // A routine of its own at `sites` uses the list too.
  const routineSites = (routines?.routines ?? []).some((r) => r.internet === 'sites');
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
      <WithHint
        about={t('Internet')}
        hint={
          <>
            <p>{t('Text from the web is text from strangers, and a run that reads it can be steered by it. The level decides what such a run could send out, not whether it can be steered.')}</p>
            <p>{state.noBuilder ? t('The commands of a run have no network at any level.') : t('The builder always has the internet. The commands of an assistant or routine run have no network at any level.')}</p>
            {active && INTERNET_AGENT_NOTES[active] && <p>{INTERNET_AGENT_NOTES[active]()}</p>}
          </>
        }
      >
        <h3 className="settings-heading" id="internet-title">
          {t('Internet')}
        </h3>
      </WithHint>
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
                    {levelName(level)}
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
    </section>
  );
}

/** The sites of the level `sites`: host names, a leading `*.` for a host and its subdomains. */
function SiteList({ sites, client, used }: { sites: string[]; client: BoardClient; used: boolean }) {
  const [draft, setDraft] = useState('');
  const { busy, error, clear, run } = useAction();
  const full = sites.length >= INTERNET_SITES_MAX;

  const save = (next: string[]) => run(() => client.setInternet({ sites: next }));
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
      <WithHint
        about={t('Your sites')}
        hint={
          <>
            {tx('For “{level}”. A name such as {host} is that host only; {wildcard} is the host and its subdomains. At most {max}.', {
              level: levelName('sites'),
              host: <code>{'example.org'}</code>,
              wildcard: <code>{'*.example.org'}</code>,
              max: INTERNET_SITES_MAX,
            })}
          </>
        }
      >
        <h4 className="settings-heading">{t('Your sites')}</h4>
      </WithHint>
      {used && sites.length === 0 && <p className="field-hint">{t('The list is empty: until you add a site, a run at this level can only search.')}</p>}
      {!used && <p className="field-hint">{t('No level uses the list now.')}</p>}
      {sites.length > 0 && (
        <ul className="internet-site-list" aria-label={t('Your sites')}>
          {sites.map((site) => (
            <li key={site} className="internet-site">
              <code>{site}</code>
              <button type="button" className="icon-button" aria-label={t('Remove {site}', { site })} disabled={busy !== null} onClick={() => void save(sites.filter((s) => s !== site))}>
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
            clear();
          }}
        />
        <button type="submit" className="button" disabled={busy !== null || full || !draft.trim()}>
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
  const label = AGENT_SERVICES[agent];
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
            ? t('ChatGPT takes a "/" only for its local models: ollama/<model> or lmstudio/<model>.')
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
  const kindName = KIND_NAMES[kind]();
  return (
    <li className="model-row" data-kind={kind}>
      <p className="model-name">{kindName}</p>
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
        {error ?? (saved ? t('Saved.') : '')}
      </p>
    </li>
  );
}
