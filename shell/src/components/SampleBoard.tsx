// A small board that stands still beside the form of the pages a person arrives on (AuthLayout): its
// day and three tiles, with a made-up family's data. It is a picture of what a board looks like, drawn
// by the page itself with the page's look, mode and language: it loads nothing, nothing in it can be
// pressed, and a screen reader passes it by, as the sentence above it says what this is. Only where the
// panel stands beside the form (atelier.css).

import { t } from '../i18n/index.ts';
import { CheckIcon } from './icons.tsx';

export function SampleBoard() {
  const todos = [
    { text: t('Call the landlord'), done: true },
    { text: t('Book the train'), done: false },
    { text: t('Buy a birthday card'), done: false },
  ];
  return (
    <div className="sample-board" aria-hidden="true" data-testid="sample-board">
      <p className="sample-day">{t('Bins go out tonight, and it’s Grandma’s birthday on Saturday.')}</p>
      <div className="sample-tiles">
        <div className="sample-tile sample-tall">
          <span className="sample-name">{t('To-do')}</span>
          <ul>
            {todos.map(({ text, done }) => (
              <li key={text} data-done={done ? '' : undefined}>
                <span className="sample-tick">{done && <CheckIcon size={9} />}</span>
                <span>{text}</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="sample-tile">
          <span className="sample-name">{t('Weather')}</span>
          <span className="sample-figure">
            21° <span className="sample-aside">{t('Sunny')}</span>
          </span>
        </div>
        <div className="sample-tile">
          <span className="sample-name">{t('Trip to Lisbon')}</span>
          <span className="sample-figure">
            12 <span className="sample-aside">{t('days to go')}</span>
          </span>
        </div>
      </div>
    </div>
  );
}
