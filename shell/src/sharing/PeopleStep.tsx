// A tile that knows its people, before it knows anybody: the step in its place that asks the person, and its owner's switch
// in the Share dialog.
//
// The step stands in the tile's place, instead of its frame, the first time a person opens it, so the
// tile learns nothing of them before they answered: it is text and two buttons of the same kind, read
// the same with the pointer, a finger or the keyboard, and never the press that puts a tile to use.
// The words say all that is given (the name the person chose, and an id of that
// tile alone), to whom (the owner and the others it is shared with by name), where else the tile is
// shown with what it keeps, and, for a page someone else wrote, who wrote it by the hub's own record.

import { useId } from 'react';
import { useAction } from '../action.ts';
import { WithHint } from '../components/Hint.tsx';
import { SpinnerIcon, UsersIcon } from '../components/icons.tsx';
import { useAccount } from '../entry/index.ts';
import { t } from '../i18n/index.ts';
import type { PageAuthor, PeopleAnswer, TilePeople } from '../server/index.ts';
import { settingsPlace } from '../settings-place.ts';
import type { AccountUser } from '../shared/index.ts';
import { answerPeople } from '../tile/index.ts';

/** Who wrote a page that is not the owner's own builder's, in one sentence. */
function authorSentence(author: PageAuthor): string {
  switch (author.kind) {
    case 'source':
      return t('Its page is published by the source {name}, which so learns the names, and a tile’s page can pass on what it knows.', { name: author.name });
    case 'gallery':
      return t('Its page was written by {name}: their code learns the names, and a tile’s page can pass on what it knows.', { name: author.name });
    case 'unknown':
      return t('This server has no record of where its page came from: whoever wrote it, that code learns the names, and a tile’s page can pass on what it knows.');
  }
}

interface StepProps {
  /** The tile as this person's board names it. */
  tile: string;
  title: string;
  /** Whose tile it is; null for the user's own. */
  owner: AccountUser | null;
  info: TilePeople;
}

/** The step before a tile that knows its people, in the tile's place, until the person answers. */
export function PeopleStep({ tile, title, owner, info }: StepProps) {
  // The name the person chose, which the tile would be given.
  const myName = useAccount()?.user.name ?? null;
  const headId = useId();
  const textId = useId();
  const { busy, error, run } = useAction();
  const answer = (value: PeopleAnswer) => run(() => answerPeople(tile, value), value);
  // Besides the owner, for anyone else; everyone it is shared with, for the owner.
  const rest = owner ? info.others - 1 : info.others;
  // The two answers stand at the step's foot, always in the tile; what they answer takes the room left
  // above them and scrolls there when the tile is small, and is each answer's description too.
  return (
    <section className="people-step" aria-labelledby={headId} data-testid="people-step">
      <div className="people-step-body">
        <h4 className="people-step-heading" id={headId}>
          <UsersIcon size={13} /> {t('Show your name in “{title}”?', { title })}
        </h4>
        <div className="people-step-texts" id={textId}>
          <p className="people-step-text">
            {owner
              ? rest > 0
                ? t('This tile is {owner}’s (@{handle}). It would show your name to {owner} and the other person it is shared with.|This tile is {owner}’s (@{handle}). It would show your name to {owner} and the {n} others it is shared with.', { owner: owner.name, handle: owner.handle, n: rest })
                : t('This tile is {owner}’s (@{handle}). It would show your name to {owner}.', { owner: owner.name, handle: owner.handle })
              : rest > 0
                ? t('This is your tile. It would show your name to the one person you share it with.|This is your tile. It would show your name to the {n} people you share it with.', { n: rest })
                : t('This is your tile. It would show your name to the people you share it with by name.')}{' '}
            {myName
              ? t('It would be given the name you chose, “{name}”, and an id of this tile alone, never your handle.', { name: myName })
              : t('It would be given the name you chose, and an id of this tile alone, never your handle.')}{' '}
            {t('With your name, it can also keep marks that only you set, such as a to-do you ticked off. Without it, it shows only that someone is looking.')}
          </p>
          {info.alsoShown && info.alsoShown.length > 0 && (
            <p className="people-step-text" data-testid="people-also-shown">
              {t('It is also shown on a page or by a public link: there without names, but with whatever it keeps in its data.')}
            </p>
          )}
          {info.author && <p className="people-step-text">{authorSentence(info.author)}</p>}
          <p className="people-step-text people-step-later">
            {t('You can change your answer at any time in {place}. What the tile kept in its data until then stays there.', { place: settingsPlace('people') })}
          </p>
        </div>
      </div>
      <div className="people-step-actions">
        <button type="button" className="button" disabled={busy !== null} aria-describedby={textId} onClick={() => void answer('yes')}>
          {busy === 'yes' && <SpinnerIcon size={12} />} {t('Show my name')}
        </button>
        <button type="button" className="button" disabled={busy !== null} aria-describedby={textId} onClick={() => void answer('no')}>
          {busy === 'no' && <SpinnerIcon size={12} />} {t('Use it without my name')}
        </button>
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

interface SwitchProps {
  /** The tile's people besides the owner: named one by one, or on the lists chosen now. */
  people: number;
  /** Whether it is shared with somebody by name now, alone or on a list. */
  listed: boolean;
  /** Whether it is shared with everyone on the server now, which the switch does not go with. */
  everyone: boolean;
  /** Who wrote its page, by the hub's record of the published board; none for the owner's own builder. */
  author?: PageAuthor;
  on: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
}

/** The owner's switch in the share dialog of a tile made to know its people, with what follows from it. */
export function PeopleSwitch({ people, listed, everyone, author, on, disabled, onChange }: SwitchProps) {
  const tooMany = people + 1 > 30;
  return (
    <section className="share-section people-switch" aria-labelledby="share-tile-people" data-testid="people-switch">
      <WithHint
        about={t('Its people')}
        hint={
          <>
            <p>
              {t(
                'It then knows those who said yes by the name they chose and an id of this tile alone, and which of them is looking, and it keeps marks that only each person sets for themself, such as a to-do they ticked off. Your page and a public link show it without names, but with whatever it keeps in its data.',
              )}
            </p>
            <p>{t('Only the people you share it with by name, alone or on a list, and you.')}</p>
          </>
        }
      >
        <h3 id="share-tile-people" className="share-heading">
          {t('Its people')}
        </h3>
      </WithHint>
      <ul className="share-options">
        <li>
          <label className="share-option">
            <input type="checkbox" checked={on} disabled={disabled || (!on && (!listed || tooMany || everyone))} onChange={() => onChange(!on)} />
            <span className="share-option-text">
              <span className="share-option-name">{t('Let this tile know the people it is shared with')}</span>
            </span>
          </label>
        </li>
      </ul>
      <p className="share-hint">{t('Each of them is asked once whether it may show their name, and can change that in their settings.')}</p>
      <p className="share-hint" data-testid="people-author">
        {author ? authorSentence(author) : t('Your own builder wrote its page. A tile’s page can pass on what it knows.')}
      </p>
      {!on && !listed && <p className="share-hint">{t('Share it with someone first: it knows only people it is shared with by name.')}</p>}
      {everyone && <p className="share-hint">{t('It is shared with everyone on this server. A tile that knows its people is shared with people by name only.')}</p>}
      {tooMany && <p className="share-hint">{t('It is shared with {n} people by name; a tile knows at most 30 people, you included.', { n: people })}</p>}
    </section>
  );
}
