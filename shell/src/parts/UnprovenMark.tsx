import { t } from '../i18n/index.ts';
import type { TileServer } from '../server/index.ts';

/** Says of a server that it cannot prove which Tilee it runs; nothing of one that can. */
export function UnprovenMark({ server }: { server: TileServer }) {
  if (server.standing !== 'unproven') return null;
  const why = t('{server} cannot prove that it runs an unchanged Tilee.', { server: server.name });
  return (
    <span className="unproven" title={why}>
      <span aria-hidden="true">{t('unproven')}</span>
      <span className="sr-only">{why}</span>
    </span>
  );
}
