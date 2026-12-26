// What becomes of the person's own changes when a tile that they changed gets a newer version. The window begins with the
// tile that has both, live, so that they see it before they say yes. Where both changed the same, their builder can make
// one tile of them first. The new version alone is there as well, and says what it takes away.

import { useId } from 'react';
import { AlertIcon } from '../components/icons.tsx';
import { session } from '../entry/index.ts';
import { t } from '../i18n/index.ts';
import { useAnswer } from '../parts/use-answer.ts';
import type { TileUpdate, TileUpdateMerge, TileUpdateMerged } from '../server/index.ts';
import { ensureData, PreviewFrame } from '../tile/index.ts';
import type { BuilderAsk } from './builder-asks.ts';
import { loadFull } from './library.ts';
import { BuilderWorks, Failed } from './Stage.tsx';
import { useSurroundings } from './surroundings.ts';

/** That the new version alone takes the person's changes away. */
export const ChangesGo = () => (
  <p className="panel-notice" data-tone="danger" role="note" data-testid="update-edited">
    <AlertIcon size={14} />
    <span>{t('This tile was changed on your board since you took it. The update replaces those changes; the tile’s history keeps them.')}</span>
  </p>
);

interface Props {
  update: TileUpdate;
  merge: TileUpdateMerge;
  keeps: boolean;
  onKeeps: (keeps: boolean) => void;
  builder: Pick<BuilderAsk, 'working' | 'error'>;
  /** The update is on its way. */
  busy: boolean;
  /** Escape was pressed in the tile. */
  onEscape: () => void;
}

export function OwnChanges({ update, merge, keeps, onKeeps, builder, busy, onEscape }: Props) {
  const headingId = useId();
  const other = (
    <button type="button" className="link-button" disabled={busy} onClick={() => onKeeps(!keeps)}>
      {keeps ? t('Take the new version without my changes') : t('Keep my changes')}
    </button>
  );
  if (!keeps) {
    return (
      <section className="share-section" aria-label={t('Your changes')} data-testid="update-own" data-keeps="false">
        <ChangesGo />
        {other}
      </section>
    );
  }
  return (
    <section className="share-section" aria-labelledby={headingId} data-testid="update-own" data-keeps="true">
      <h3 id={headingId} className="share-heading">
        {t('Your changes')}
      </h3>
      {merge.tile ? (
        <>
          <p className="share-hint">
            {merge.byBuilder ? t('Your builder combined your changes with the new version. This is how it looks.') : t('You changed this tile, and your changes stay. This is how it looks with the new version.')}
          </p>
          <Both update={update} tile={merge.tile} onEscape={onEscape} />
        </>
      ) : (
        <Open laidOut={merge.laidOut} working={builder.working} />
      )}
      <Failed>{builder.error}</Failed>
      {!builder.working && other}
    </section>
  );
}

/** Both changed the same: what the builder can do, or that it is at it. */
function Open({ laidOut, working }: { laidOut: boolean; working: boolean }) {
  const { noBuilder } = session.use();
  if (working) return <BuilderWorks>{t('The builder is combining them. This can take a few minutes. You can close this window: its answer in the chat leads back here.')}</BuilderWorks>;
  return (
    <p className="share-hint">
      {noBuilder
        ? t('Your changes to this tile and the new version do not go together by themselves. You can stay with yours, or take the new version without your changes.')
        : laidOut
          ? t('The builder has not combined them yet. Its answer in the chat may say why.')
          : t('Your changes to this tile and the new version do not go together by themselves. Your builder can combine them. You see the result here before anything changes on your board.')}
    </p>
  );
}

/**
 * The tile with both, to be tried. It has what the person's tile holds; one whose newer version somebody else wrote has
 * the made-up example, as that page is not on their board yet.
 */
function Both({ update: { widget, title, source }, tile: { hash, preview }, onEscape }: { update: TileUpdate; tile: TileUpdateMerged; onEscape: () => void }) {
  const { tokens } = useSurroundings();
  const isTheirs = !source.starter && !source.mine;
  const { value: holds, error } = useAnswer(async () => ({ data: isTheirs ? (await loadFull(source)).example : (await ensureData(widget)).data }), [hash]);
  if (preview === null) return null;
  return (
    <>
      <div className="tile gallery-preview tile-update-preview" data-live="">
        {(holds || error !== null) && <PreviewFrame key={hash} url={preview} name={widget} example={holds?.data ?? null} title={title} tokens={tokens} tryIn={null} live onEscape={onEscape} />}
      </div>
      <p className="field-hint">{isTheirs ? t('It shows made-up data here. Nothing you press in it here is kept.') : t('Nothing you press in it here is kept.')}</p>
    </>
  );
}
