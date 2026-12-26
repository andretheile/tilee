// The part of a tile's Share dialog about people, one by one: here by their name or handle, and on other servers by their
// address, which takes a second step.

import { useState, type RefObject } from 'react';
import { CheckIcon } from '../components/icons.tsx';
import { useAccount } from '../entry/index.ts';
import { t } from '../i18n/index.ts';
import { useKept, type Audience, type ShareAccess, type ShareProposal } from '../server/index.ts';
import { PersonRows } from './Audience.tsx';
import { FarConfirm, FarRows } from './FarGiven.tsx';
import { farPerson, givenIn, otherServers, proposeFar } from './other-servers.ts';
import { PersonField } from './PersonField.tsx';
import type { Steps } from './share-steps.ts';
import { sharePerson, stopPerson, useKnownPeople } from './shares.ts';

export function ShareWithPeople({ tile, persons, steps, field }: { tile: string; persons: NonNullable<Audience['persons']>; steps: Steps; field: RefObject<HTMLInputElement | null> }) {
  const server = useAccount()?.server ?? null;
  const known = useKnownPeople();
  const others = useKept(otherServers).value;
  /** What was just done with a person, said to a screen reader and shown under the field. */
  const [told, setTold] = useState<string | null>(null);
  /** Somebody on another server is to have the tile, and the user has yet to confirm what is shown. */
  const [proposal, setProposal] = useState<ShareProposal | null>(null);

  const share = async (handle: string, access: ShareAccess) => {
    setTold(null);
    const now = await steps.step('person', () => sharePerson(tile, handle, access));
    const person = now.persons?.find((p) => p.handle === handle);
    setTold(t('Shared with {name} (@{handle}).', { name: person?.name ?? handle, handle }));
  };
  const propose = async (address: string) => {
    setTold(null);
    setProposal(await steps.step('person', () => proposeFar(tile, address)));
  };
  const change = (handle: string, access: ShareAccess) => {
    setTold(null);
    void steps.run('persons', () => sharePerson(tile, handle, access));
  };
  const stop = (handle: string) => {
    const person = persons.find((p) => p.handle === handle);
    setTold(null);
    void steps.run('persons', async () => {
      await stopPerson(tile, handle);
      setTold(t('No longer shared with {name} (@{handle}).', { name: person?.name ?? handle, handle }));
      // Their row went, with the button that was pressed.
      field.current?.focus({ preventScroll: true });
    });
  };
  const backToField = (said: string | null) => {
    setProposal(null);
    setTold(said);
    window.setTimeout(() => field.current?.focus({ preventScroll: true }));
  };
  return (
    <section className="share-section" aria-labelledby="share-people">
      <h3 id="share-people" className="share-heading">
        {t('People')}
      </h3>
      {proposal ? (
        <FarConfirm
          key={proposal.code}
          proposal={proposal}
          onAgain={setProposal}
          onDone={(share) => backToField(t('Offered to {name}. They see it once they take it.', { name: farPerson(share) }))}
          onBack={() => backToField(null)}
        />
      ) : (
        <PersonField
          field={field}
          known={known}
          suggest={known.filter((person) => !persons.some((p) => p.handle === person.handle))}
          serverName={server}
          disabled={steps.finished === false}
          action={t('Share')}
          onShare={share}
          onShareFar={others ? propose : undefined}
        />
      )}
      <p className="share-status share-told" role="status">
        {told && (
          <>
            <CheckIcon size={12} /> {told}
          </>
        )}
      </p>
      <PersonRows persons={persons} disabled={steps.busy !== null} onAccess={change} onStop={stop} />
      <FarRows shares={givenIn(others, tile)} onStopped={(share) => backToField(t('No longer shared with {name}.', { name: farPerson(share) }))} />
    </section>
  );
}
