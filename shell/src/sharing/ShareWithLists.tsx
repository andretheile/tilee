// The part of a tile's Share dialog about the person's lists, and everyone on this server.

import { WithHint } from '../components/Hint.tsx';
import { SpinnerIcon } from '../components/icons.tsx';
import { linkTo } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import type { OwnedList } from '../server/index.ts';
import { ListRows } from './Audience.tsx';
import type { Choice, Steps } from './share-steps.ts';

interface Props {
  /** The person's lists; null while they are not here yet. */
  lists: readonly OwnedList[] | null;
  choice: Choice;
  /** Somebody with whom it is shared one by one may change what is in it. */
  editors: boolean;
  steps: Steps;
  onChange: (key: keyof Choice, to: Partial<Choice>) => void;
  /** The person goes to their lists. */
  onLeave: () => void;
}

export function ShareWithLists({ lists, choice, editors, steps, onChange, onLeave }: Props) {
  const anyEditors = editors || choice.lists.some((list) => list.access === 'edit') || choice.instance === 'edit';
  return (
    <section className="share-section" aria-labelledby="share-groups">
      <h3 id="share-groups" className="share-heading">
        {t('Lists')}
      </h3>
      <ListRows
        lists={lists}
        chosen={choice.lists}
        instance={choice.instance}
        disabled={steps.still}
        onLists={(next) => onChange('lists', { lists: next })}
        onInstance={(instance) => onChange('instance', { instance })}
      />
      <a
        className="dialog-link"
        href="/lists"
        onClick={(event) => {
          linkTo('/lists')(event);
          if (event.defaultPrevented) onLeave();
        }}
      >
        {t('Manage your lists')}
      </a>
      {anyEditors && (
        <WithHint
          about={t('Can tick and add')}
          hint={<p>{t('The tile is told that name too, so it can learn who its editors are. Your AI treats what they write as their text, never as instructions.')}</p>}
        >
          <p className="share-hint" data-testid="share-edit-hint">
            {t('Whoever may tick and add changes it for everyone who sees it, and their name shows with their change.')}
          </p>
        </WithHint>
      )}
      {(steps.busy === 'lists' || steps.busy === 'instance') && (
        <p className="share-status" role="status">
          <SpinnerIcon size={12} /> {t('Saving…')}
        </p>
      )}
    </section>
  );
}
