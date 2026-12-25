// The parts a project of packages is shown with, wherever a person says yes to one: a request in
// Settings, Projects, the step before a tile of the library that goes with one is taken, and the
// offer of such a tile. Everything in them is what the hub read itself (the lock's packages and
// versions, the record's hosts) or text of someone else's, shown as text.

import type { PackageVersion } from '../shared/index.ts';
import { t } from '../i18n/index.ts';
import { Facts } from '../components/Facts.tsx';

export function Hosts({ hosts, before }: { hosts: string[]; before?: string[] }) {
  const added = before ? hosts.filter((h) => !before.includes(h)) : [];
  const removed = before ? before.filter((h) => !hosts.includes(h)) : [];
  const wild = hosts.filter((h) => h.startsWith('*.'));
  return (
    <>
      <p className="field-hint">{hosts.length ? t('It may reach, over https only: {hosts}', { hosts: hosts.join(', ') }) : t('It may reach no host.')}</p>
      {added.length > 0 && <p className="field-hint">{t('New hosts: {hosts}', { hosts: added.join(', ') })}</p>}
      {removed.length > 0 && <p className="field-hint">{t('Hosts it may no longer reach: {hosts}', { hosts: removed.join(', ') })}</p>}
      {/* A wildcard is every name under it, whoever holds them. */}
      {wild.map((h) => (
        <p key={h} className="field-hint project-caution">
          {t('{host} means every address that ends in .{domain}, whoever runs it: what the code sends there, anyone with a site under that name can receive.', { host: h, domain: h.slice(2) })}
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
      {t('Once it runs, this code will be able to read and change your tiles’ tables (and those of your other projects) and your files, and the assistant runs its commands for you. It runs as a user of its own and cannot read your keys and passwords, your sign-ins or other projects’ folders.')}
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
      <summary>{t('Every package the lock names (in all: {n})', { n: String(packages.length) })}</summary>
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
        ? t('It comes from PyPI as a ready-made package, checked against its hash before it is installed; nothing of it is built or run while it is installed.')
        : t('It and {n} other package come from PyPI as ready-made packages, each checked against its hash before it is installed; nothing of them is built or run while they are installed.|It and {n} other packages come from PyPI as ready-made packages, each checked against its hash before it is installed; nothing of them is built or run while they are installed.', { n: count - 1 })}
    </p>
  );
}
