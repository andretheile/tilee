// One tile on somebody's page.

import { useState, type CSSProperties, type ReactNode } from 'react';
import { EmbedBody, EmbedNote } from '../components/Embed.tsx';
import { SiteBody, SiteOpenLink } from '../components/Site.tsx';
import { WidgetFrame } from '../components/WidgetFrame.tsx';
import type { DataSource } from '../data-source.ts';
import { t } from '../i18n/index.ts';
import type { AccountPage, PageWidget } from '../server/index.ts';
import type { PinnedTile, ThemeTokens } from '../shared/index.ts';
import { shownTitle } from '../tile-names.ts';
import { Stopped } from './Visitor.tsx';

interface Props {
  entry: PinnedTile;
  order: number;
  widget: PageWidget | undefined;
  page: AccountPage;
  tokens: ThemeTokens;
  source: DataSource;
  /** "Put on my board", for a visitor who has one. */
  place: ReactNode;
}

export function PageTile({ entry, order, widget, page, tokens, source, place }: Props) {
  const [fault, setFault] = useState<{ revision: string; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  if (!widget) return null;
  const title = shownTitle(widget.manifest);
  const style = { '--x': entry.x + 1, '--y': entry.y + 1, '--w': entry.w, '--h': entry.h, '--order': order } as CSSProperties;
  const currentFault = fault?.revision === widget.revision ? fault.message : null;
  return (
    <div className="cell" style={style}>
      <article className="tile tile-page" data-widget={entry.widget} data-zone="page" data-state={currentFault ? 'error' : 'ok'} aria-label={t('{title}, by {name}', { title, name: page.owner.name })}>
        <header className="tile-bar">
          <h3 className="tile-title">{title}</h3>
          {widget.embed && <EmbedNote embed={widget.embed} />}
          {widget.site && <SiteOpenLink site={widget.site} title={title} />}
          {place}
        </header>
        <div className="tile-body">
          {widget.site ? (
            // A site of the account, at its public address.
            <SiteBody
              key={widget.revision}
              url={widget.url}
              site={widget.site}
              title={t('{title}, by {name} (@{handle})', { title, name: page.owner.name, handle: page.owner.handle })}
              owner={false}
              foreign={page.viewer.kind !== 'owner'}
            />
          ) : widget.embed ? (
            <EmbedBody
              key={widget.revision}
              embed={widget.embed}
              title={t('{title}, by {name} (@{handle})', { title, name: page.owner.name, handle: page.owner.handle })}
              owner={false}
              foreign={page.viewer.kind !== 'owner'}
            />
          ) : currentFault ? (
            <Stopped
              message={currentFault}
              onReload={() => {
                setFault(null);
                setAttempt((n) => n + 1);
              }}
            />
          ) : (
            <WidgetFrame
              key={`${widget.revision}:${attempt}`}
              name={entry.widget}
              dataKey={entry.widget}
              url={widget.url}
              // A page has no way to open a tile: each shows the whole of itself in its place.
              view="open"
              title={t('{title}, by {name} (@{handle})', { title, name: page.owner.name, handle: page.owner.handle })}
              tokens={tokens}
              source={source}
              write={null}
              writesNeedGesture={false}
              viewer={page.viewer.kind === 'user' ? page.viewer.handle : null}
              // The page's owner's widget, for anyone else who looks: in use only after a press on its
              // tile, also for a visitor without an account.
              foreign={page.viewer.kind !== 'owner'}
              onFault={(message) => setFault({ revision: widget.revision, message })}
              onRuntimeError={() => {}}
            />
          )}
        </div>
      </article>
    </div>
  );
}
