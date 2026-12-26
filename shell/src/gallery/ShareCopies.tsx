// "Copies for others", the second part of a tile's Share dialog, and the same path under a builder's answer in the chat
// (`CopyPath`, one implementation for both places, each showing the copy as it is now): others take a copy of their own,
// with made-up data in place of the person's. Three stages as one short path, each in its order:
//
// 1. A copy with made-up data. The builder makes it in `offers/<widget>/`: the button asks it by itself (a message of the
//    person's in the builder's chat, which starts a run on their agent), or the person asks it in their own words there;
//    the dialog may be closed meanwhile, and the answer has this path under it. The copy is shown as it would be offered:
//    live with its example (folded at first in the chat), its facts, every file folded, what the hub refuses in it with
//    its file and line (CopyView.tsx).
// 2. In this server's gallery: the consent with its full text, whose version goes with the offer, and the hash of what was
//    shown; a copy that changed meanwhile is shown again (ServerStage.tsx).
// 3. In the gallery for everyone, on a server with an account at the gallery's host only: the card, filled from the entry,
//    the tile and the person's name, the proposal's own consent, and one button that makes the idea's folder and proposes
//    exactly it. The files were shown in stage 2 (EveryoneStage.tsx).
//
// A stage that is done says so in one line; the next one is open. The two consents stay two ticks, each for its own step;
// the administrator's Send and Merge stay the administrator's.
//
// A new version of a tile offered before is one step (UpdatePath.tsx). When the tile changed after its copy, the dialog
// says so and the builder makes a new copy on one button.

import { useState } from 'react';
import { AlertIcon, WrenchIcon } from '../components/icons.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { errorSentence } from '../error-sentence.ts';
import { relativeTime, useNow } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { useAnswer } from '../parts/use-answer.ts';
import type { BuilderAsk } from './builder-asks.ts';
import { copyOutdated, useCopyAsk } from './copies.ts';
import { CopyView } from './CopyView.tsx';
import { EveryoneStage } from './EveryoneStage.tsx';
import { libraryEntry } from './library.ts';
import { useLibraryNews } from './news.ts';
import { fixRequest, pinRequest, prepareRequest } from './requests.ts';
import { ServerStage } from './ServerStage.tsx';
import { BuilderWorks, Failed, Stage } from './Stage.tsx';
import { useSurroundings } from './surroundings.ts';
import { UpdatePath } from './UpdatePath.tsx';
import { useCopy, type ShownCopy } from './use-copy.ts';

/** `name`: the tile's folder; `title`: what the board calls it, until the copy has a title of its own. */
export function ShareCopies({ name, title }: { name: string; title: string }) {
  return (
    <section className="share-section share-copies" aria-labelledby="share-copies" data-testid="share-copies">
      <h3 id="share-copies" className="share-heading" tabIndex={-1}>
        {t('Copies for others')}
      </h3>
      <p className="share-hint">{t('Others take a copy of their own, with made-up data in place of yours. Nobody sees a copy before you say yes.')}</p>
      <CopyPath tile={name} title={title} place="dialog" />
    </section>
  );
}

/** Where the path stands: in the tile's Share dialog, or under a builder's answer in the chat. */
interface PathProps {
  tile: string;
  title: string;
  place: 'dialog' | 'chat';
}

export function CopyPath(props: PathProps) {
  const ask = useCopyAsk(props.tile);
  const shown = useCopy(props.tile, ask.ended);
  const { copy } = shown;
  return (
    <div className="copy-path" data-place={props.place}>
      {copy.kind === 'loading' && <LoadingRows />}
      {copy.kind === 'error' && (
        <div className="panel-notice" data-tone="danger" role="alert">
          <AlertIcon size={14} />
          <p>{copy.message}</p>
          <button type="button" className="button button-small" onClick={shown.again}>
            {t('Try again')}
          </button>
        </div>
      )}
      <Path {...props} ask={ask} shown={shown} />
    </div>
  );
}

/** The entry in this server's gallery with its proposal for everyone and what a new one starts from; `id` null: nothing to load. */
function useOfferedEntry(id: string | null, version: number) {
  const { value, error, again } = useAnswer(id === null ? null : () => libraryEntry(id), [id, version, useLibraryNews()]);
  return { full: value?.id === id && value?.version === version ? value : null, error: error ? errorSentence(error) : null, again };
}

/** The three stages of a tile's copy for others, or the one step of its new version, as they are now. */
function Path({ tile, title, place, ask, shown }: PathProps & { ask: BuilderAsk; shown: ShownCopy }) {
  const { board } = useSurroundings();
  const proposals = board.galleryProposals === true;
  const now = useNow();
  const { copy, changed, reload } = shown;
  const inChat = place === 'chat';
  const prepared = copy.kind === 'prepared' ? copy.offer : null;
  const known = copy.kind === 'none' ? copy : prepared;
  const entry = known?.entry ?? null;
  const live = entry && !entry.removed ? entry : null;
  /** In this server's gallery, as the copy is now (or, with no copy, as it was offered). */
  const offered = live !== null && (prepared === null || live.same);
  const { full, error: fullError, again: onStale } = useOfferedEntry(proposals && live ? live.id : null, live?.version ?? 0);
  /** Why the proposal of a new version did not go, after its offer did: said at stage 3. */
  const [carried, setCarried] = useState<string | null>(null);
  if (!known) return null;

  const making = inChat ? t('The builder is making the copy.') : t('The builder is making the copy. You can close this: you get a notification when the copy is ready.');
  const fix = () => ask.ask(fixRequest(tile));
  const outdated = copyOutdated(known.tileChangedAt, prepared?.preparedAt ?? null, live?.offeredAt ?? null) && (
    <Outdated ask={ask} making={making} offered={offered ? live.version : null} onAsk={() => ask.ask(prepareRequest(tile))} />
  );
  if (live && prepared && !live.same) {
    return (
      <>
        {outdated}
        <UpdatePath
          tile={tile}
          title={title}
          shown={shown}
          prepared={prepared}
          entry={live}
          full={full}
          loading={proposals && full === null && fullError === null}
          inChat={inChat}
          working={ask.working}
          now={now}
          onFix={fix}
          onDone={(proposeError) => {
            setCarried(proposeError);
            reload();
          }}
        />
        <Failed>{ask.error}</Failed>
      </>
    );
  }
  return (
    <>
      {outdated}
      <ol className="copy-stages">
        <Stage n={1} stage="copy" state={prepared ? 'done' : ask.working ? 'waits' : 'open'} title={t('A copy with made-up data')} at={prepared && relativeTime(prepared.preparedAt, now)}>
          {!prepared ? (
            <AskForCopy ask={ask} making={making} onAsk={() => ask.ask(prepareRequest(tile))} />
          ) : (
            !offered && <CopyView offer={prepared} title={title} changed={changed > 0} working={ask.working} folded={inChat} onFix={fix} />
          )}
          <Failed>{ask.error}</Failed>
        </Stage>
        <ServerStage tile={tile} state={offered ? 'done' : prepared ? 'open' : 'later'} prepared={prepared} entry={entry} shown={shown} now={now} />
        {proposals && <EveryoneStage offered={offered} entry={full} loadError={fullError} carried={carried} working={ask.working} onPin={() => ask.ask(pinRequest(tile))} onStale={onStale} />}
      </ol>
    </>
  );
}

/** The tile is another one than its copy: the builder makes a new one. `offered`: the version in the gallery, when that is the copy as it is now. */
function Outdated({ ask, making, offered, onAsk }: { ask: BuilderAsk; making: string; offered: number | null; onAsk: () => void }) {
  return (
    <div className="copy-outdated" data-testid="copy-outdated">
      <p>{offered === null ? t('Your tile changed since this copy was made.') : t('Your tile changed since you offered version {version}.', { version: offered })}</p>
      {ask.working ? (
        <BuilderWorks>{making}</BuilderWorks>
      ) : (
        <button type="button" className="button button-primary" onClick={onAsk}>
          <WrenchIcon size={13} />
          {t('Make a new copy')}
        </button>
      )}
    </div>
  );
}

function AskForCopy({ ask, making, onAsk }: { ask: BuilderAsk; making: string; onAsk: () => void }) {
  if (ask.working) return <BuilderWorks>{making}</BuilderWorks>;
  return (
    <>
      <p>{t('The builder makes it from your tile, without your data, names or keys. You look at it here before anyone else sees it.')}</p>
      {ask.ended && <p className="share-hint">{t('The builder ended without a copy. Its answer is in the chat.')}</p>}
      <button type="button" className="button button-primary" onClick={onAsk}>
        <WrenchIcon size={13} />
        {t('Ask the builder to make it')}
      </button>
      <p className="share-hint">{t('This sends the builder a message of yours, which uses your AI as any message does. You can close this meanwhile.')}</p>
    </>
  );
}
