// What is behind the tiles, in the settings: nothing, one of the gradients or the person's own picture, and how much of it
// shows.

import { useId, useRef } from 'react';
import { useAction } from '../action.ts';
import { GRADIENTS } from './Backdrop.tsx';
import { Hint } from '../components/Hint.tsx';
import { ImageIcon, SpinnerIcon, TrashIcon } from '../components/icons.tsx';
import { errorSentence } from '../error-sentence.ts';
import { formatNumber, t } from '../i18n/index.ts';
import { HubError } from '../request.ts';
import { GRADIENT_PRESETS, type GradientPreset, type ThemeBackground, type ThemeFile } from '../shared/index.ts';
import { removePicture, uploadPicture, usePicture } from './picture.ts';

const BACKGROUND_DIM_MAX = 0.7;
const BACKGROUND_BLUR_MAX = 24;
const TILE_OPACITY_MIN = 0.6;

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

interface BackgroundProps {
  theme: ThemeFile;
  scheme: 'light' | 'dark';
  onChange: (patch: Partial<ThemeFile>) => void;
}

export function Background({ theme, scheme, onChange }: BackgroundProps) {
  const { background } = theme;
  const [dim, blur, opacity] = [useId(), useId(), useId()];
  return (
    <section className="settings-section">
      <h3 className="settings-heading">{t('Background')}</h3>
      <Backgrounds theme={theme} scheme={scheme} onChange={(next) => onChange({ background: next })} />
      {background.kind !== 'none' && (
        <div className="settings-pair settings-pair-wrap">
          <div>
            <h4 className="settings-subheading">
              <label htmlFor={dim}>{t('Dim')}</label>
              <span className="settings-value">{percent(background.dim ?? 0)}</span>
            </h4>
            <input
              id={dim}
              type="range"
              min={0}
              max={BACKGROUND_DIM_MAX}
              step={0.05}
              value={background.dim ?? 0}
              onChange={(event) => onChange({ background: { ...background, dim: Number(event.target.value) } })}
            />
          </div>
          <div>
            <h4 className="settings-subheading">
              <label htmlFor={blur}>{t('Blur')}</label>
              {/* i18n-ignore: a unit, the same in both languages. */}
              <span className="settings-value">{formatNumber(background.blur ?? 0)} px</span>
            </h4>
            <input
              id={blur}
              type="range"
              min={0}
              max={BACKGROUND_BLUR_MAX}
              step={1}
              value={background.blur ?? 0}
              onChange={(event) => onChange({ background: { ...background, blur: Number(event.target.value) } })}
            />
          </div>
          <div>
            <h4 className="settings-subheading">
              <label htmlFor={opacity}>{t('Tiles')}</label>
              <span className="settings-value">{theme.tileOpacity >= 1 ? t('Solid') : percent(theme.tileOpacity)}</span>
            </h4>
            <input
              id={opacity}
              type="range"
              min={TILE_OPACITY_MIN}
              max={1}
              step={0.05}
              value={theme.tileOpacity}
              onChange={(event) => onChange({ tileOpacity: Number(event.target.value) })}
            />
          </div>
        </div>
      )}
    </section>
  );
}

interface BackgroundsProps {
  theme: ThemeFile;
  scheme: 'light' | 'dark';
  onChange: (background: ThemeBackground) => void;
}

/** None, the gradient presets, or the user's own picture with upload and remove. */
function Backgrounds({ theme: { background }, scheme, onChange }: BackgroundsProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const { busy, error, run } = useAction((failure) => (failure instanceof HubError && failure.code === 'unsupported_image' ? t('Use a PNG, JPEG or WebP picture.') : errorSentence(failure)));
  const picture = usePicture();
  const keep = { ...(background.kind !== 'none' && background.dim !== undefined ? { dim: background.dim } : {}), ...(background.kind !== 'none' && background.blur !== undefined ? { blur: background.blur } : {}) };

  const upload = (file: File) =>
    run(async () => {
      try {
        await uploadPicture(file);
        onChange({ kind: 'image', ...keep });
      } finally {
        if (fileRef.current) fileRef.current.value = '';
      }
    }, 'upload');

  const remove = () =>
    run(async () => {
      await removePicture();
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
