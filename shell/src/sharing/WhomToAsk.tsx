// Whom a question goes to: the people of the tile, each to be ticked or left out.

import { useEffect, useState } from 'react';
import { useAction } from '../action.ts';
import { initials } from '../components/people.ts';
import { LoadingRows } from '../components/Skeleton.tsx';
import { t } from '../i18n/index.ts';
import type { AskablePeople, AskablePerson, PreparedAsk } from '../server/index.ts';
import { ASK_PEOPLE_MAX } from '../shared/index.ts';
import { askablePeople } from './asks.ts';
import { useSurroundings } from './surroundings.ts';

/** Whom a question about the tile can go to, asked once when the window opens, and who of them is chosen. */
export function useWhomToAsk(dataKey: string, prepared: PreparedAsk | null) {
  const { handle } = useSurroundings();
  const [whom, setWhom] = useState<AskablePeople | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const { error, run } = useAction();
  useEffect(() => {
    void run(async () => {
      const answer = await askablePeople(dataKey, handle);
      const can = answer.people.filter((person) => !person.not);
      setWhom(answer);
      // Whom it was prepared for; else everyone at first, to take off whom it is not for, and nobody where they are too many for one question.
      const meant = prepared && new Set(prepared.people.map((person) => person.id));
      setPicked(new Set(meant ? can.filter((person) => meant.has(person.id)).map((person) => person.id) : can.length <= ASK_PEOPLE_MAX ? can.map((person) => person.id) : []));
    });
    // Once, when the window opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const chosen = (whom?.people ?? []).filter((person) => picked.has(person.id)).map((person) => person.id);
  return { whom, error, chosen, choose: (people: Iterable<string>) => setPicked(new Set(people)) };
}

export function personNote(person: AskablePerson): string | null {
  if (person.not === 'no') return t('Cannot be asked');
  if (person.not === 'today') return t('Was asked often enough by you today');
  return person.owner ? t('The tile’s owner') : null;
}

export function WhomToAsk({ whom, error, chosen, onChoose, id }: { whom: AskablePeople | null; error: string | null; chosen: readonly string[]; onChoose: (people: string[]) => void; id: string }) {
  if (!whom) return error ? <p className="form-error" role="alert">{error}</p> : <LoadingRows />;
  const can = whom.people.filter((person) => !person.not).map((person) => person.id);
  const all = can.length > 0 && can.every((person) => chosen.includes(person));
  return (
    <section className="share-section" aria-labelledby={`${id}-people`}>
      <div className="ask-people-head">
        <h3 className="share-heading" id={`${id}-people`}>
          {t('Whom you ask')}
        </h3>
        {can.length > 2 && can.length <= ASK_PEOPLE_MAX && (
          <button type="button" className="link-button" onClick={() => onChoose(all ? [] : can)}>
            {all ? t('Nobody#ask') : t('Everyone#ask')}
          </button>
        )}
      </div>
      {whom.people.length === 0 ? (
        <p className="share-hint">{t('There is nobody here you can ask: the tile is shared with nobody by name.')}</p>
      ) : (
        <ul className="share-options ask-people">
          {whom.people.map((person) => (
            <li key={person.id}>
              <label className="share-option">
                <input
                  type="checkbox"
                  checked={chosen.includes(person.id)}
                  disabled={person.not !== undefined}
                  onChange={() => onChoose(chosen.includes(person.id) ? chosen.filter((one) => one !== person.id) : [...chosen, person.id])}
                />
                <span className="avatar" aria-hidden="true">
                  {initials(person.name)}
                </span>
                <span className="share-option-text">
                  <span className="share-option-name">{person.name}</span>
                  {personNote(person) && <span className="share-option-meta">{personNote(person)}</span>}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
      {chosen.length > ASK_PEOPLE_MAX && <p className="share-hint" role="status">{t('One question goes to at most {max} people.', { max: ASK_PEOPLE_MAX })}</p>}
    </section>
  );
}
