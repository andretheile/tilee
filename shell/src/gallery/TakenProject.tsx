import { t } from '../i18n/index.ts';
import { FromPyPI, Hosts, MainPackage, PackagesList, Reach } from '../parts/ProjectParts.tsx';
import type { EntryProjectView, LibraryEntry } from '../server/index.ts';
import { settingsPlace } from '../words/settings-place.ts';

/**
 * The project of packages an entry goes with, as the hub copied it from the record of the person who
 * offered it, or, for a gallery's idea, the gallery's project it names: what will be installed, what
 * it will reach, what they (or the gallery) say it is for, and what its code can do. Shown before the
 * script, with the same parts as a request in Settings, Projects.
 */
export function TakenProject({ project, from: { by, gallery } }: { project: EntryProjectView; from: Pick<LibraryEntry, 'by' | 'gallery'> }) {
  return (
    <section className="dialog-part take-project" aria-labelledby="take-project" data-testid="take-project">
      <h3 id="take-project" className="dialog-part-title">
        {t('Its project: {name}', { name: project.name })}
      </h3>
      <p className="share-hint">{t('Taking it sets this project up for you first, and the tile follows. It shows in {place}, where you can remove it.', { place: settingsPlace('projects') })}</p>
      {gallery && (
        <p className="share-hint" data-testid="take-project-gallery">
          {gallery.host
            ? t('The project comes from the gallery at {host}, as its maintainers merged it; nobody on this server checked its packages.', { host: gallery.host })
            : t('The project comes from the gallery shared with everyone, as its maintainers merged it; nobody on this server checked its packages.')}
        </p>
      )}
      <MainPackage p={project} />
      <FromPyPI count={project.packages.length} />
      <PackagesList packages={project.packages} />
      <Hosts hosts={project.hosts} />
      {project.purpose && (
        <p className="field-hint" data-testid="take-project-purpose">
          {gallery ? t('What the gallery says it is for: {purpose}', { purpose: project.purpose }) : t('What {name} says it is for: {purpose}', { name: by.name, purpose: project.purpose })}
        </p>
      )}
      <Reach />
    </section>
  );
}
