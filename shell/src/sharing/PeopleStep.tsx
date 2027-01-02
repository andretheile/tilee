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
import { useAction } from '../parts/action.ts';
import { WithHint } from '../parts/Hint.tsx';
import { SpinnerIcon, UsersIcon } from '../parts/icons.tsx';
import { useAccount } from '../entry/index.ts';
import { t } from '../i18n/index.ts';
import type { AccountUser, PageAuthor, PeopleAnswer, TilePeople } from '../server/index.ts';
import { settingsPlace } from '../words/settings-place.ts';
import { answerPeople } from '../tile/index.ts';

/** Who wrote a page that is not the owner's own builder's, in one sentence. */
function authorSentence(author: PageAuthor): string {
  switch (author.kind) {
    case 'source':
      return t('{name} gets your name too, because the tile’s page comes from there. It can pass the name on.', { name: author.name });
    case 'gallery':
      return t('{name} wrote this tile’s page. It can pass your name on.', { name: author.name });
    case 'unknown':
      return t('It isn’t known who wrote this tile’s page. It can pass your name on.');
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
                ? t('This tile belongs to {owner} (@{handle}). {owner} and one other person will see your name.|This tile belongs to {owner} (@{handle}). {owner} and {n} others will see your name.', { owner: owner.name, handle: owner.handle, n: rest })
                : t('This tile belongs to {owner} (@{handle}). {owner} will see your name.', { owner: owner.name, handle: owner.handle })
              : rest > 0
                ? t('The person you share it with will see your name.|The {n} people you share it with will see your name.', { n: rest })
                : t('Everyone you share it with will see your name.')}{' '}
            {myName
              ? t('It gets the name “{name}”, but not your username.', { name: myName })
              : t('It gets the name you chose, but not your username.')}{' '}
            {t('It can then remember what you ticked off.')}
          </p>
          {info.alsoShown && info.alsoShown.length > 0 && (
            <p className="people-step-text" data-testid="people-also-shown">
              {t('It can also be seen publicly. Names are left out there, but not what the tile has saved.')}
            </p>
          )}
          {info.author && <p className="people-step-text">{authorSentence(info.author)}</p>}
          <p className="people-step-text people-step-later">
            {t('You can change this in {place}. What the tile has already saved stays.', { place: settingsPlace('people') })}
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
    <section className="dialog-part people-switch" aria-labelledby="share-tile-people" data-testid="people-switch">
      <WithHint
        about={t('Its people')}
        hint={
          <>
            <p>
              {t(
                'The tile learns the names of everyone who agrees and who is looking right now. It also remembers what each person ticks off. In public it shows no names.',
              )}
            </p>
            <p>{t('Only you and the people you share it with directly or through a list.')}</p>
          </>
        }
      >
        <h3 id="share-tile-people" className="dialog-part-title">
          {t('Its people')}
        </h3>
      </WithHint>
      <ul className="share-options">
        <li>
          <label className="share-option">
            <input type="checkbox" checked={on} disabled={disabled || (!on && (!listed || tooMany || everyone))} onChange={() => onChange(!on)} />
            <span className="share-option-text">
              <span className="share-option-name">{t('This tile can show names')}</span>
            </span>
          </label>
        </li>
      </ul>
      <p className="share-hint">{t('Each person is asked once and can change their answer later.')}</p>
      <p className="share-hint" data-testid="people-author">
        {author ? authorSentence(author) : t('Your builder wrote this tile. It can pass names on.')}
      </p>
      {!on && !listed && <p className="share-hint">{t('Share it with someone first.')}</p>}
      {everyone && <p className="share-hint">{t('This only works if you share it with individual people, not with everyone.')}</p>}
      {tooMany && <p className="share-hint">{t('This works with up to 30 people, including you. It’s shared with {n}.', { n: people })}</p>}
    </section>
  );
}
