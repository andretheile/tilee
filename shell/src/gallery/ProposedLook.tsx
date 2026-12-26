// A look that somebody proposed for everyone, as the administrator who decides it sees it: drawn in light and in dark, the
// words of its card, how well it reads, and the colours that are shown otherwise than they were chosen.

import { LookSamples } from '../components/StylePicker.tsx';
import { formatNumber, t } from '../i18n/index.ts';
import type { ProposedLook as Proposed } from '../server/index.ts';
import { useSurroundings } from './surroundings.ts';
import { madeFrom } from './words.ts';

export function ProposedLook({ proposed: { look, en, de, credit, after, moved, contrast } }: { proposed: Proposed }) {
  const { theme } = useSurroundings();
  const ratio = (value: number) => formatNumber(value, { maximumFractionDigits: 1 });
  return (
    <section className="settings-section" data-testid="proposed-look">
      <h3 className="settings-heading">{t('The look')}</h3>
      <LookSamples look={{ ...look, name: '' }} theme={theme} />
      <dl className="look-words">
        <dt>{en.title}</dt>
        <dd>{en.description}</dd>
        {de && (
          <>
            <dt lang="de">{de.title}</dt>
            <dd lang="de">{de.description}</dd>
          </>
        )}
      </dl>
      <p className="field-hint">{credit ? t('Credited to {name}.', { name: credit }) : t('Without a name to be credited by.')}</p>
      {after && <p className="field-hint">{madeFrom(after)}</p>}
      <p className="field-hint">{t('The lowest contrast of any text is {light} to 1 in light and {dark} to 1 in dark.', { light: ratio(contrast.light), dark: ratio(contrast.dark) })}</p>
      {moved.length > 0 && (
        <>
          <p className="field-hint">{t('So that everything reads, some colours are shown in another shade than they were chosen:')}</p>
          <ul className="look-moved">
            {moved.map(({ field, from, to }) => (
              <li key={field}>
                <code>{field}</code>
                <Colour value={from} />
                <span className="sr-only">{t('is shown as')}</span>
                <span aria-hidden="true">→</span>
                <Colour value={to} />
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

const Colour = ({ value }: { value: string }) => (
  <span className="look-colour">
    <span className="look-swatch" style={{ background: value }} aria-hidden="true" />
    <code>{value}</code>
  </span>
);
