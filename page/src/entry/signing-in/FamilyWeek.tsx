// The picture of the pages a person arrives on (FrontPage.tsx, and the panel of AuthLayout.tsx): what Tilee
// is, told with one week of a made-up family. A shift plan and a calendar stand above, somebody asks who
// takes the child to daycare, and the tile below answers, down to the one day on which nobody can, for which
// Grandma is asked on her phone. The days stand in the same columns above and below, so that the eye
// goes down that day. It is drawn by the page itself with the page's look, mode and language: it loads
// nothing, nothing in it can be pressed or moves, and for a screen reader it is one picture with one sentence.

import { formatDate, t } from '../../i18n/index.ts';

/** Monday to Friday of some week, for their names; and the day on which nobody of the two can. */
const DAYS = [1, 2, 3, 4, 5].map((day) => new Date(2024, 0, day, 12));
const HARD = 3;
/** The hues of Kim and Alex, told apart by their names first. */
const KIM = 265;
const ALEX = 150;

export function FamilyWeek() {
  const kim = { name: 'Kim', hue: KIM }; // i18n-ignore: names
  const alex = { name: 'Alex', hue: ALEX }; // i18n-ignore
  const grandma = { name: t('Grandma') };
  const early = t('Early');
  const late = t('Late');
  return (
    <div className="week" role="img" aria-label={t('An example: from Kim’s shifts and Alex’s calendar, a tile works out who takes Emil to daycare. On Thursday nobody can collect him, so it asks Grandma.')} data-testid="family-week">
      <div className="week-card">
        <Days />
        <Row label={t('Kim’s shifts')} cells={[early, early, late, late, t('Off#shift')]} />
        <Row label={t('Alex’s calendar')} cells={['10:00', '', '', '16:00', '8:00']} />
      </div>
      <p className="week-asked">{t('Who takes Emil to daycare, and when do we need Grandma?')}</p>
      <div className="week-card">
        <span className="week-name">{t('Daycare')}</span>
        <p className="week-answer">{t('Thursday needs Grandma.')}</p>
        <p className="week-why">{t('Kim works late, and Alex has a call.')}</p>
        <Days />
        <Row label={t('Brings')} cells={[alex, alex, kim, kim, kim]} />
        <Row label={t('Collects')} cells={[kim, kim, alex, grandma, alex]} />
      </div>
      <div className="week-card week-phone">
        <span className="week-name">{t('On Grandma’s phone')}</span>
        <p className="week-question">{t('Can you collect Emil on Thursday at 16:00?')}</p>
        <div className="week-answers">
          <span className="week-yes">{t('Yes')}</span>
          <span>{t('No')}</span>
        </div>
      </div>
    </div>
  );
}

function Days() {
  return (
    <div className="week-row week-days">
      <span />
      {DAYS.map((day, i) => (
        <span key={i} data-hard={i === HARD ? '' : undefined}>
          {formatDate(day, { weekday: 'short' })}
        </span>
      ))}
    </div>
  );
}

/** What stands in a plan on each day, or who does it. */
type Cell = string | { name: string; hue?: number };

function Row({ label, cells }: { label: string; cells: Cell[] }) {
  return (
    <div className="week-row">
      <span className="week-name">{label}</span>
      {cells.map((cell, i) => {
        const who = typeof cell === 'string' ? null : cell;
        return (
          <span
            key={i}
            className="week-cell"
            data-hard={i === HARD && who?.hue === undefined ? '' : undefined}
            data-empty={cell === '' ? '' : undefined}
            style={who?.hue === undefined ? undefined : ({ '--week-hue': who.hue } as React.CSSProperties)}
          >
            {who ? who.name : (cell as string)}
          </span>
        );
      })}
    </div>
  );
}
