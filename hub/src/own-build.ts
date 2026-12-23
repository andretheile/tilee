// What this hub may say of its own build, for a server that asks which release another one runs
// (docker/README.md, "Official builds"). It is this server's own word: a changed hub could say the
// same, so it shows an honest server's build and proves nothing about a dishonest one.
//
// Three things tell it. The image carries the release it was built for and the repository it was built
// from (BUILD_RELEASE and BUILD_SOURCE, build arguments of docker/hub.Dockerfile, which
// .github/workflows/release.yml sets). No image can hold its own checksum, so scripts/up, which starts
// the container, hands in the name and checksum the image was fetched under (HUB_IMAGE).

import { SOURCE_REPOSITORY_URL } from './shared/types.ts';

/** Where the hub's image of the official builds is published. */
const OFFICIAL_HUB_IMAGE = 'ghcr.io/andretheile/tilee-hub';

/**
 * - a release and the checksum of its published image, as `releases.json` lists them
 *   (`images.hub.digest`);
 * - `changed`: built from another repository than the official one, and it says so;
 * - null: it cannot tell, as for a hub built from source on its server.
 */
export type OwnBuild = { release: string; image: string } | 'changed' | null;

/** Reads the three from the environment; throws, naming the setting, for a value of another form. */
export function ownBuild(env: NodeJS.ProcessEnv): OwnBuild {
  const source = (env.BUILD_SOURCE ?? '').trim();
  const release = (env.BUILD_RELEASE ?? '').trim();
  const image = (env.HUB_IMAGE ?? '').trim();
  if (release && !/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/.test(release)) throw new Error(`BUILD_RELEASE must be a version tag such as v0.6.0, got "${release.slice(0, 80)}"`);
  const parts = /^([a-z0-9.-]+(?:\/[a-z0-9._-]+)+)@(sha256:[0-9a-f]{64})$/.exec(image);
  if (image && !parts) throw new Error(`HUB_IMAGE must be an image with its checksum (<name>@sha256:<64 hexadecimal digits>), got "${image.slice(0, 200)}"; scripts/up sets it, leave it out of .env`);
  if (source && source !== SOURCE_REPOSITORY_URL) return 'changed';
  if (!source || !release || parts?.[1] !== OFFICIAL_HUB_IMAGE) return null;
  return { release, image: parts[2]! };
}
