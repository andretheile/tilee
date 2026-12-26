// A tile's own words for a person: what its widget.json gives in their language, else what it gives for everyone.

type Language = 'en' | 'de';

/** `"en"` or `"de"` of a widget.json: the title, description, connect button's title and set-up steps' titles in that language. */
interface ManifestWords {
  title?: string;
  description?: string;
  connect?: string;
  /** A title for a step of `setup`, by its id. */
  steps?: Record<string, string>;
}

/** What of a widget.json has words in it. */
interface Worded {
  title: string;
  connect?: { title: string };
  en?: ManifestWords;
  de?: ManifestWords;
}

/**
 * The name of a tile for a person who reads `lang`: its title in that language where its
 * widget.json gives one, else its title. Wherever a tile is named to a person, it is named so.
 */
export function manifestTitle(manifest: Worded, lang: Language): string {
  return manifest[lang]?.title ?? manifest.title;
}

/** The connect button's title for a person who reads `lang`, as manifestTitle: from `en`/`de` where given, else `connect.title`. */
export function manifestConnect(manifest: Omit<Worded, 'title'>, lang: Language): string | undefined {
  return manifest.connect && (manifest[lang]?.connect ?? manifest.connect.title);
}

/** A set-up step's title for a person who reads `lang`, as manifestTitle: from `en`/`de`'s `steps` where given, else the step's own. */
export function manifestStep(manifest: Pick<Worded, 'en' | 'de'>, step: { id: string; title: string }, lang: Language): string {
  return manifest[lang]?.steps?.[step.id] ?? step.title;
}
