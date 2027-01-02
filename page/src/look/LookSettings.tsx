// The settings of the board's look: light or dark, the looks and the person's own ones, the background, the size of the
// text, and what else may be changed of a look.

import { WithHint } from '../parts/Hint.tsx';
import { PlugIcon } from '../parts/icons.tsx';
import { WaitingForWorkspace } from '../parts/Waking.tsx';
import { prefersDark } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import { waitsForWake } from '../parts/edits.ts';
import { Segmented } from '../parts/Segmented.tsx';
import { DEFAULT_THEME, presetOf, STYLE_LOOKS, themeScheme, type ThemeFile, type ThemeFontSize } from '../shared/index.ts';
import { useWorkspace } from '../workspace/index.ts';
import { Adjustments } from './Adjustments.tsx';
import { AdvancedLooks } from './AdvancedLooks.tsx';
import { Background } from './Background.tsx';
import type { PaintedPlace } from './mix.ts';
import { OwnLooks } from './OwnLooks.tsx';
import { LookCards, lookText, ownLookTitle } from './StylePicker.tsx';
import { TileColours } from './TileColours.tsx';
import { backTo, leavesOpen, withLook, withStyle } from './theme-file.ts';
import { useThemeOnItsWay, wears, type HasLook } from './theme.ts';
import { useDraftLook, type ChangeLook } from './use-draft.ts';

/** `shown`: the size of the letter that stands for the choice, a step of the page's type scale. */
const SIZES: { value: ThemeFontSize; shown: string; name: () => string }[] = [
  { value: 'small', shown: 'var(--fs-xs)', name: () => t('Small') },
  { value: 'medium', shown: 'var(--fs-l)', name: () => t('Medium') },
  { value: 'large', shown: 'var(--fs-xl)', name: () => t('Large') },
  { value: 'xlarge', shown: 'var(--fs-2xl)', name: () => t('Extra large') },
];

interface LookSettingsProps {
  /** As the hub has it, without a look that the person only tries. */
  board: HasLook;
  /** What the person sees the board called, for the name of a look they save as a file. */
  boardName: string;
  /** The tiles and folders on the board, in the order it is read. */
  places: readonly PaintedPlace[];
  /** The person's own looks can be given to others: the board is on a server. */
  shares: boolean;
  /** A change reaches the board: it wakes a sleeping workspace, or is made on the hub. */
  online: boolean;
  /** Hands the beginning of a request to the builder; undefined for a person without one. */
  onBuilder?: (text: string) => void;
}

export function LookSettings({ board, boardName, places, shares, online, onBuilder }: LookSettingsProps) {
  const { draft, change, tryOut, remove } = useDraftLook(board);
  const looks = board.looks ?? [];
  const titled = ({ look, style }: ThemeFile) => {
    const own = looks.find(({ name }) => name === look);
    return own ? ownLookTitle(own) : lookText({ style }).name();
  };
  const before = draft.style === DEFAULT_THEME.style ? board.lookBefore : undefined;
  return (
    <fieldset className="settings-body" disabled={!online}>
      <Reaches online={online} />
      <LightOrDark theme={draft} change={change} />

      <section className="settings-section">
        <h3 className="settings-heading">{t('Choose a look')}</h3>
        {/* The one that the board has goes back to how it came. */}
        <LookCards theme={draft} label={t('Choose a look')} onPick={(style) => (wears(draft, { style }) ? change((now) => withStyle(now, style)) : tryOut({ style }))} />
        {before && (
          <button type="button" className="button" onClick={() => change((now) => backTo(before, now))}>
            {t('Back to “{look}”', { look: titled(before) })}
          </button>
        )}
      </section>

      {STYLE_LOOKS[draft.style].paints && <TileColours theme={draft} places={places} change={change} />}

      {(looks.length > 0 || onBuilder) && (
        <OwnLooks
          looks={looks}
          theme={draft}
          onPick={(look) => (wears(draft, look) ? change((now) => withLook(now, look)) : tryOut(look.name))}
          onRemove={remove}
          shares={shares}
          onBuilder={onBuilder && (() => onBuilder(t('Make me a look for my board: ')))}
        />
      )}

      {leavesOpen(draft, 'background') && <Background theme={draft} scheme={themeScheme(draft, prefersDark())} onChange={(patch) => change((now) => ({ ...now, ...patch }))} />}
      <SizeAndSpacing theme={draft} change={change} />
      <Adjustments theme={draft} title={titled(draft)} boardName={boardName} change={change} />
      <AdvancedLooks theme={draft} change={change} onTryCss={(css) => tryOut({ css })} />

      <footer className="settings-reset">
        <button type="button" className="button" onClick={() => change(() => ({ ...DEFAULT_THEME }))}>
          {t('Back to the defaults')}
        </button>
      </footer>
    </fieldset>
  );
}

/** What is said while a change cannot reach the board, or waits for the workspace to wake. */
function Reaches({ online }: { online: boolean }) {
  const waits = waitsForWake(useThemeOnItsWay(), useWorkspace());
  if (online) return waits && <WaitingForWorkspace />;
  return (
    <p className="dialog-notice" role="status">
      <PlugIcon size={13} /> {t('Your AI is offline. You can change the look when it’s back.')}
    </p>
  );
}

interface PartProps {
  theme: ThemeFile;
  change: ChangeLook;
}

function LightOrDark({ theme, change }: PartProps) {
  return (
    <section className="settings-section">
      <WithHint about={t('Light or dark')} hint={theme.mode === 'auto' && presetOf(theme).darkFirst && t('Neon is always dark with Automatic.')}>
        <h3 className="settings-heading">{t('Light or dark')}</h3>
      </WithHint>
      <Segmented
        label={t('Light or dark')}
        value={theme.mode}
        choices={[
          { value: 'auto', label: t('Automatic') },
          { value: 'light', label: t('Light') },
          { value: 'dark', label: t('Dark') },
        ]}
        onChoose={(mode) => change((now) => ({ ...now, mode }))}
      />
    </section>
  );
}

function SizeAndSpacing({ theme, change }: PartProps) {
  return (
    <section className="settings-section settings-pair">
      <div>
        <h3 className="settings-heading">{t('Text size')}</h3>
        <Segmented
          label={t('Text size')}
          value={theme.fontSize}
          choices={SIZES.map(({ value, shown, name }) => ({ value, label: 'A', name: name(), className: 'size-label', style: { fontSize: shown } }))}
          onChoose={(fontSize) => change((now) => ({ ...now, fontSize }))}
        />
      </div>
      {leavesOpen(theme, 'density') && (
        <div>
          <h3 className="settings-heading">{t('Spacing')}</h3>
          <Segmented
            label={t('Spacing')}
            value={theme.density}
            choices={[
              { value: 'comfortable', label: t('Comfortable') },
              { value: 'compact', label: t('Compact') },
            ]}
            onChoose={(density) => change((now) => ({ ...now, density }))}
          />
        </div>
      )}
    </section>
  );
}
