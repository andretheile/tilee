// The parts a project of packages is shown with, wherever a person says yes to one: a request in
// Settings, Projects, the step before a tile of the library that goes with one is taken, and the
// offer of such a tile. Everything in them is what the hub read itself (the lock's packages and
// versions, the record's hosts) or text of someone else's, shown as text.

import type { PackageVersion } from '../server/index.ts';
import { t } from '../i18n/index.ts';
import { Facts } from './Facts.tsx';

export function Hosts({ hosts, before }: { hosts: string[]; before?: string[] }) {
  const added = before ? hosts.filter((h) => !before.includes(h)) : [];
  const removed = before ? before.filter((h) => !hosts.includes(h)) : [];
  const wild = hosts.filter((h) => h.startsWith('*.'));
  return (
    <>
      <p className="field-hint">{hosts.length ? t('Sites it can reach, over https only: {hosts}', { hosts: hosts.join(', ') }) : t('It can’t reach any site.')}</p>
      {added.length > 0 && <p className="field-hint">{t('New hosts: {hosts}', { hosts: added.join(', ') })}</p>}
      {removed.length > 0 && <p className="field-hint">{t('Sites it can no longer reach: {hosts}', { hosts: removed.join(', ') })}</p>}
      {/* A wildcard is every name under it, whoever holds them. */}
      {wild.map((h) => (
        <p key={h} className="field-hint project-caution">
          {t('{host} means every address that ends in .{domain}, no matter who owns it. Anyone with a site under that name can receive what the code sends there.', { host: h, domain: h.slice(2) })}
        </p>
      ))}
    </>
  );
}

/**
 * What the code can reach in the workspace once it runs, said
 * before the yes in plain words, besides its hosts.
 */
export function Reach() {
  return (
    <p className="field-hint project-reach">
      {t('Once it runs, this code can read and change your files and the tables of your tiles and projects, and the assistant runs its commands for you. It can’t read your keys, passwords and sign-ins, or the folders of other projects.')}
    </p>
  );
}

/** A package's page on PyPI, at its version (name and version as the hub checked them). */
function pypiPage(p: PackageVersion): string {
  return `https://pypi.org/project/${encodeURIComponent(p.name)}/${encodeURIComponent(p.version)}/`;
}

export function PackagesList({ packages }: { packages: PackageVersion[] }) {
  return (
    <details className="project-subjects">
      <summary>{t('All packages it names ({n})', { n: String(packages.length) })}</summary>
      <ul>
        {packages.map((p) => (
          <li key={p.name}>
            <code>
              {p.name} {p.version}
            </code>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** The main package, its version and its page on PyPI. */
export function MainPackage({ p }: { p: { package: string; version: string } }) {
  return (
    <p className="field-hint">
      <Facts
        of={[
          t('Package: {name} {version}', { name: p.package, version: p.version }),
          <a href={pypiPage({ name: p.package, version: p.version })} target="_blank" rel="noreferrer noopener">
            {t('its page on PyPI')}
          </a>,
        ]}
      />
    </p>
  );
}

export function FromPyPI({ count }: { count: number }) {
  return (
    <p className="field-hint">
      {count <= 1
        ? t('It comes ready-made from PyPI and is checked before it’s installed (by its hash). None of it runs during installation.')
        : t('It and {n} other package come ready-made from PyPI and are checked before they’re installed (by their hash). None of it runs during installation.|It and {n} other packages come ready-made from PyPI and are checked before they’re installed (by their hash). None of it runs during installation.', { n: count - 1 })}
    </p>
  );
}
