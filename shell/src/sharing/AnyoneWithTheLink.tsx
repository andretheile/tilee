// The part of a tile's Share dialog about its public link.

import { useEffect, useRef, useState } from 'react';
import { WithHint } from '../components/Hint.tsx';
import { CheckIcon, CopyIcon, LinkIcon, SpinnerIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';
import type { PublicLink } from '../server/index.ts';
import type { Steps } from './share-steps.ts';
import { createPublicLink, revokePublicLink } from './shares.ts';

export function AnyoneWithTheLink({ tile, link, steps }: { tile: string; link: PublicLink | null; steps: Steps }) {
  return (
    <section className="share-section" aria-labelledby="share-public">
      <WithHint about={t('Anyone with the link')} hint={<p>{t('They never change it, and never see who did. Search engines are asked to stay away. Revoking the link stops it at once.')}</p>}>
        <h3 id="share-public" className="share-heading">
          {t('Anyone with the link')}
        </h3>
      </WithHint>
      {link ? (
        <Address url={link.url} steps={steps} onRevoke={() => void steps.run('public', () => revokePublicLink(tile))} />
      ) : (
        <button type="button" className="button" disabled={steps.still} onClick={() => void steps.run('public', () => createPublicLink(tile))}>
          {steps.busy === 'public' ? <SpinnerIcon size={13} /> : <LinkIcon size={13} />}
          {t('Create public link')}
        </button>
      )}
      <p className="share-hint">{t('Whoever has the link sees this tile without signing in.')}</p>
    </section>
  );
}

function Address({ url, steps, onRevoke }: { url: string; steps: Steps; onRevoke: () => void }) {
  const field = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      // No clipboard access: select the address so it can be copied by hand.
      field.current?.select();
    }
  };
  return (
    <div className="share-link">
      <input ref={field} className="input" readOnly value={url} aria-label={t('Public link')} onFocus={(event) => event.currentTarget.select()} />
      <div className="share-link-actions">
        <button type="button" className="button" onClick={() => void copy()}>
          {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
          {copied ? t('Copied') : t('Copy')}
        </button>
        <button type="button" className="button button-danger" disabled={steps.busy !== null} onClick={onRevoke}>
          {steps.busy === 'public' && <SpinnerIcon size={13} />}
          {t('Revoke')}
        </button>
      </div>
    </div>
  );
}
