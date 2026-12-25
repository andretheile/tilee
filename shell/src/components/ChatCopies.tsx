// A tile's copy for others under a builder's answer. A run that made or changed a copy
// (`message.prepared`) has the copy's next step under its answer: the path of the tile's Share dialog
// (CopyPath, the one implementation of it), as it is now, so that an answer from long ago shows what
// was done since and never a button for something that is over. Only the latest answer with a copy of
// a tile has it; an older one says in one line that a later one has.
//
// A run that changed a tile which is in this server's gallery (`message.changedOffered`) has one quiet
// line in the row of next steps under its answer while the tile's copy is older than the answer: the
// tile is in the gallery as version N and has changed since, and "Make a new copy" sends the builder
// the message the dialog's button sends. Nothing is made without that press: a copy costs a run.

import { useEffect, useState } from 'react';
import type { CopyStanding, ThemeTokens } from '../shared/index.ts';
import { errorSentence, type BoardClient, type ClientState } from '../client.ts';
import { prepareRequest } from '../gallery.ts';
import { t } from '../i18n/index.ts';
import { SpinnerIcon, WrenchIcon } from './icons.tsx';
import { copyOutdated, CopyPath } from './ShareCopies.tsx';

/** The copy of one tile under the answer of the run that made it. */
export function ChatCopy({
  name,
  title,
  client,
  state,
  tokens,
  latest,
}: {
  name: string;
  title: string;
  client: BoardClient;
  state: ClientState;
  tokens: ThemeTokens;
  /** Whether this is the latest answer with a copy of this tile: only that one shows the path. */
  latest: boolean;
}) {
  if (!latest) {
    return (
      <p className="chat-copy-later" data-widget={name}>
        {t('A later answer has the newer copy of “{title}”.', { title })}
      </p>
    );
  }
  return (
    <section className="chat-copy" data-widget={name} aria-label={t('Copy of “{title}” for others', { title })}>
      <p className="chat-copy-title">{t('Copy of “{title}” for others', { title })}</p>
      <CopyPath name={name} title={title} client={client} state={state} tokens={tokens} proposals={state.board?.galleryProposals === true} place="chat" />
    </section>
  );
}

/**
 * The hint under a builder's answer that changed a tile which is in this server's gallery: shown
 * while the tile's copy is older than the answer (`at`), as the hub says where the tile stands now.
 */
export function ChangedHint({ name, title, at, client, state }: { name: string; title: string; at: string; client: BoardClient; state: ClientState }) {
  const [standing, setStanding] = useState<CopyStanding | null>(null);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ask = state.copyAsks[name];
  const working = asking || (ask !== undefined && !ask.ended);
  const offersStamp = state.offersStamp?.widget === name ? state.offersStamp.n : 0;

  useEffect(() => {
    let current = true;
    client.copyStanding(name).then(
      (answer) => current && setStanding(answer),
      () => current && setStanding(null),
    );
    return () => {
      current = false;
    };
  }, [client, name, state.libraryStamp, offersStamp]);

  const entry = standing?.entry ?? null;
  if (!standing || !entry || entry.removed || !copyOutdated(at, standing.preparedAt, entry.offeredAt)) return null;

  const request = async () => {
    setAsking(true);
    setError(null);
    try {
      await client.askBuilderFor(name, prepareRequest(name));
    } catch (failure) {
      setError(errorSentence(failure));
    } finally {
      setAsking(false);
    }
  };

  return (
    <div className="chat-next-hint" data-testid="changed-hint" data-widget={name}>
      <p className="chat-next-note">{t('“{title}” is in the gallery as version {version} and has changed since.', { title, version: entry.version })}</p>
      {working ? (
        <p className="chat-next-note" role="status">
          <SpinnerIcon size={12} /> {t('The builder is making the copy.')}
        </p>
      ) : (
        <button type="button" className="chat-suggest" onClick={() => void request()}>
          <WrenchIcon size={13} /> {t('Make a new copy')}
        </button>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
