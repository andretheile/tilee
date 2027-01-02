import { ExpandIcon, KeyIcon, PlugIcon } from '../parts/icons.tsx';
import { joinAnd, PreviewFrame } from '../tile/index.ts';
import { t } from '../i18n/index.ts';
import type { LibraryEntry, VisitorEntry } from '../server/index.ts';
import type { ThemeTokens } from '../shared/index.ts';
import { openTry } from './trying.ts';
import { byline, firstSentence, playbookSentence } from './words.ts';

/** What all cards of one gallery have in common. */
export interface CardsHere {
  tokens: ThemeTokens;
  /** The entries whose previews may be live now, and the ref of a card's preview (useLivePreviews). */
  live: { ids: ReadonlySet<string>; observe: (id: string) => (element: HTMLElement | null) => void };
  /** A frame's address went stale (useStale). */
  onStale: () => void;
  /** The product's name, which names its own gallery. */
  appName: string;
}

interface OfEntry {
  entry: LibraryEntry | VisitorEntry;
  /** It says that it needs an AI of the person's own (needsWorkspace). */
  needsWorkspace: boolean;
  /** The board lives on the hub: what the instructions for the assistant come to. */
  onHub: boolean;
}

/** What an entry's card and its window (OpenedEntry.tsx) both show it with. */
export interface EntryShown extends OfEntry, Omit<CardsHere, 'live'> {
  /** Its made-up example, once loaded, and whether it needs the width of a board where it stands open; null before. */
  example: { value: unknown; wide?: boolean } | null;
}

/**
 * What a card shows of a tile, the same for a signed-in person and a visitor: its name, one sentence, its
 * live preview with the made-up example, who made it and what it needs. A press on the card opens the tile
 * as large as the window, to be tried, and with it the rest of what is said of it (OpenedEntry.tsx). The
 * actions are each card's own.
 */
export function CardFace({ entry, titleId, live, example, tokens, onStale, appName, needsWorkspace, onHub }: EntryShown & CardsHere & { titleId: string }) {
  const { preview } = entry;
  const isLive = live.ids.has(entry.id) && example !== null && preview !== undefined;
  return (
    <>
      <div className="gallery-card-head">
        <h3 id={titleId} className="gallery-card-title">
          {entry.title}
        </h3>
        {preview !== undefined && (
          // A small mark that takes a press anywhere on its card (gallery.css), also where the preview is not live.
          <button type="button" className="icon-button gallery-card-open" aria-haspopup="dialog" aria-label={t('Try it: {title}', { title: entry.title })} title={t('Try it')} onClick={() => openTry(entry.id)}>
            <ExpandIcon size={13} />
          </button>
        )}
      </div>
      {entry.description && <p className="gallery-card-desc">{firstSentence(entry.description)}</p>}
      <div className="tile gallery-preview" ref={live.observe(entry.id)} data-entry={entry.id} data-live={isLive ? '' : undefined}>
        {isLive ? (
          // Keyed by the version: every listing seals a new address, and a frame keeps the one it loaded.
          <PreviewFrame key={`${entry.id}:${entry.version}`} url={preview} name={entry.widget} example={example.value} title={entry.title} tokens={tokens} onStale={onStale} tryIn={null} />
        ) : (
          <div className="gallery-plain" aria-hidden="true">
            <span>{entry.title}</span>
          </div>
        )}
      </div>
      <Facts entry={entry} appName={appName} needsWorkspace={needsWorkspace} onHub={onHub} />
    </>
  );
}

/** Who made it and what it needs; `whole`: also what it contacts and brings. */
export function Facts({ entry, appName, needsWorkspace, onHub, whole = false }: OfEntry & { appName: string; whole?: boolean }) {
  const { project, gallery } = entry;
  const by = byline(entry, appName);
  const contacts = whole && entry.hasScript && entry.contacts.length > 0;
  if (by === null && !contacts && !(whole && (project || entry.playbook)) && entry.wantsSecrets.length === 0 && !needsWorkspace) return null;
  const packages = project && { package: project.package, version: project.version, hosts: joinAnd(project.hosts) };
  return (
    <ul className="gallery-facts">
      {by !== null && <li className="gallery-by">{by}</li>}
      {gallery && entry.by.name && <li className="gallery-credit">{t('by {name}', { name: entry.by.name })}</li>}
      {contacts && <ContactsFact contacts={entry.contacts} />}
      {whole && packages && (
        <li data-testid="gallery-project">
          <PlugIcon size={11} />{' '}
          {gallery ? t('Installs {package} {version} from PyPI and reaches {hosts}. The gallery has it like this too.', packages) : t('Installs {package} {version} from PyPI and reaches {hosts}', packages)}
        </li>
      )}
      <SecretFacts names={entry.wantsSecrets} />
      {whole && entry.playbook && <li data-testid="gallery-playbook">{playbookSentence(entry, onHub)}</li>}
      {needsWorkspace && <li data-testid="gallery-needs-workspace">{t('Needs your AI')}</li>}
    </ul>
  );
}

export const ContactsFact = ({ contacts }: { contacts: readonly string[] }) => (
  <li>
    <PlugIcon size={11} /> {t('Data from {hosts}', { hosts: joinAnd(contacts) })}
  </li>
);

export const SecretFacts = ({ names }: { names: readonly string[] }) =>
  names.map((name) => (
    <li key={name}>
      <KeyIcon size={11} /> {t('Needs {name}', { name })}
    </li>
  ));
