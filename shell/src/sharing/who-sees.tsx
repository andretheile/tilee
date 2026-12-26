// Who sees one of the person's own tiles, in words and as the badge in its bar.

import { GlobeIcon, LinkIcon, PageIcon, UsersIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';
import type { Audience, GivenAway } from '../server/index.ts';
import { joinAnd } from '../tile/index.ts';
import { farPerson } from './other-servers.ts';

/** Who sees a tile: on this server, and the people on others that it is shared with or offered to, who are in no audience of this one. */
export interface Seers {
  audience: Audience;
  away: readonly GivenAway[];
}

/** Whether anybody else sees it, or was offered it. */
export const isShared = ({ audience, away }: Seers): boolean =>
  Boolean(audience.persons?.length || audience.lists.length > 0 || audience.instance || audience.public !== null || audience.page || away.length > 0);

/** "Shared with Theo Example, Family, everyone on this server and anyone with the link." */
export function audienceSentence({ audience, away }: Seers): string {
  const parts = [...[...(audience.persons ?? []), ...audience.lists].map((one) => one.name), ...away.map(farPerson)];
  // After "Shared with": German wants these in the dative.
  if (audience.instance) parts.push(t('everyone on this server#shared with'));
  if (audience.page) parts.push(t('everyone who opens your page'));
  if (audience.public) parts.push(t('anyone with the public link'));
  if (parts.length === 0) return t('Only you can see this tile.');
  return t('Shared with {list}.', { list: joinAnd(parts) });
}

/** "Family can tick and add." or "Family and Friends can tick and add."; empty when nobody can. */
function editorsSentence({ audience }: Seers): string {
  const editors = [...(audience.persons ?? []), ...audience.lists].filter((one) => one.access === 'edit').map((one) => one.name);
  if (audience.instance === 'edit') editors.push(t('everyone on this server'));
  if (editors.length === 0) return '';
  const who = joinAnd(editors);
  return t('{who} can tick and add.', { who: `${who.charAt(0).toUpperCase()}${who.slice(1)}` });
}

/** Who sees it, and who of them may change its data. */
export const audienceTitle = (seers: Seers): string => [audienceSentence(seers), editorsSentence(seers)].filter(Boolean).join(' ');

/**
 * One of the user's own tiles is shared: one small glyph in its bar, the widest audience deciding
 * which (a link anyone can pass on, the page, everyone here, people and lists). Who sees it is in its name and
 * tooltip, and in the tile's menu, where Share changes it.
 */
export function AudienceBadge({ audience, title }: { audience: Audience; title: string }) {
  const Icon = audience.public ? LinkIcon : audience.page ? PageIcon : audience.instance ? GlobeIcon : UsersIcon;
  return (
    <span className="share-badge" role="img" data-public={audience.public || audience.page ? '' : undefined} aria-label={title} title={title}>
      <Icon size={13} />
    </span>
  );
}
