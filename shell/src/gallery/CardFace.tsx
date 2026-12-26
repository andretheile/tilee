import { useState } from 'react';
import { KeyIcon, PlugIcon } from '../components/icons.tsx';
import { PreviewFrame } from '../components/Preview.tsx';
import { t } from '../i18n/index.ts';
import type { LibraryEntry, VisitorEntry } from '../server/index.ts';
import type { ThemeTokens } from '../shared/index.ts';
import { joinAnd } from '../tile-names.ts';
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

interface CardFaceProps extends CardsHere {
  entry: LibraryEntry | VisitorEntry;
  titleId: string;
  /** Its made-up example, once loaded; null before. */
  example: { value: unknown } | null;
  /** It says that it needs an AI of the person's own (needsWorkspace). */
  needsWorkspace: boolean;
  /** The board lives on the hub: what the instructions for the assistant come to. */
  onHub: boolean;
  /** Whether the tile stands open in the card. */
  onOpen?: (open: boolean) => void;
}

/**
 * What a card shows of a tile, the same for a signed-in person and a visitor: its name, one sentence, its
 * live preview with the made-up example, who made it and what it needs. A press on the card opens the tile
 * in it, to be tried, and with it the rest of what is said of it. The actions are each card's own.
 */
export function CardFace({ entry, titleId, live, example, tokens, onStale, appName, needsWorkspace, onHub, onOpen }: CardFaceProps) {
  /** Where the preview puts "Try it": beside the name, and so before the frame in the page. */
  const [trySlot, setTrySlot] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const { preview } = entry;
  const isLive = live.ids.has(entry.id) && example !== null && preview !== undefined;
  return (
    <>
      <div className="gallery-card-head">
        <h3 id={titleId} className="gallery-card-title">
          {entry.title}
        </h3>
        <div className="preview-try-slot" ref={setTrySlot} />
      </div>
      {entry.description && <p className="gallery-card-desc">{open ? entry.description : firstSentence(entry.description)}</p>}
      <div className="tile gallery-preview" ref={live.observe(entry.id)} data-entry={entry.id} data-live={isLive ? '' : undefined}>
        {isLive ? (
          // Keyed by the version: every listing seals a new address, and a frame keeps the one it loaded.
          <PreviewFrame
            key={`${entry.id}:${entry.version}`}
            url={preview}
            name={entry.widget}
            example={example.value}
            title={entry.title}
            tokens={tokens}
            onStale={onStale}
            tryIn={trySlot}
            opens
            onOpen={(now) => {
              setOpen(now);
              onOpen?.(now);
            }}
          />
        ) : (
          <div className="gallery-plain" aria-hidden="true">
            <span>{entry.title}</span>
          </div>
        )}
      </div>
      <Facts entry={entry} open={open} by={byline(entry, appName)} needsWorkspace={needsWorkspace} onHub={onHub} />
    </>
  );
}

/** Who made it and what it needs; `open`: also what it contacts and brings. */
function Facts({ entry, open, by, needsWorkspace, onHub }: { entry: LibraryEntry | VisitorEntry; open: boolean; by: string | null; needsWorkspace: boolean; onHub: boolean }) {
  const { project, gallery } = entry;
  const contacts = open && entry.hasScript && entry.contacts.length > 0;
  if (by === null && !contacts && !(open && (project || entry.playbook)) && entry.wantsSecrets.length === 0 && !needsWorkspace) return null;
  const packages = project && { package: project.package, version: project.version, hosts: joinAnd(project.hosts) };
  return (
    <ul className="gallery-facts">
      {by !== null && <li className="gallery-by">{by}</li>}
      {gallery && entry.by.name && <li className="gallery-credit">{t('by {name}', { name: entry.by.name })}</li>}
      {contacts && <ContactsFact contacts={entry.contacts} />}
      {open && packages && (
        <li data-testid="gallery-project">
          <PlugIcon size={11} />{' '}
          {gallery ? t('Sets up {package} {version} from PyPI, as the gallery has it, reaching {hosts}', packages) : t('Sets up {package} {version} from PyPI, reaching {hosts}', packages)}
        </li>
      )}
      <SecretFacts names={entry.wantsSecrets} />
      {open && entry.playbook && <li data-testid="gallery-playbook">{playbookSentence(entry, onHub)}</li>}
      {needsWorkspace && <li data-testid="gallery-needs-workspace">{t('Needs your AI')}</li>}
    </ul>
  );
}

export const ContactsFact = ({ contacts }: { contacts: readonly string[] }) => (
  <li>
    <PlugIcon size={11} /> {t('Gets its data from {hosts}', { hosts: joinAnd(contacts) })}
  </li>
);

export const SecretFacts = ({ names }: { names: readonly string[] }) =>
  names.map((name) => (
    <li key={name}>
      <KeyIcon size={11} /> {t('Needs {name}', { name })}
    </li>
  ));
