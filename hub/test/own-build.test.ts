// What the hub says of its own build to another server (own-build.ts).

import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { ownBuild } from '../src/own-build.ts';

const DIGEST = `sha256:${'a'.repeat(64)}`;
const OFFICIAL = { BUILD_RELEASE: 'v0.6.0', BUILD_SOURCE: 'https://github.com/andretheile/tilee', HUB_IMAGE: `ghcr.io/andretheile/tilee-hub@${DIGEST}` };

describe('what the hub says of its own build', () => {
  it('names the release and the image\'s checksum when it was started from a published image', () => {
    expect(ownBuild(OFFICIAL)).toEqual({ release: 'v0.6.0', image: DIGEST });
    expect(ownBuild({ ...OFFICIAL, BUILD_RELEASE: 'v0.7.0-rc.1' })).toEqual({ release: 'v0.7.0-rc.1', image: DIGEST });
    expect(loadConfig(OFFICIAL, []).ownBuild).toEqual({ release: 'v0.6.0', image: DIGEST });
  });

  it('says nothing when it cannot tell: built here, no release, or an image of another name', () => {
    expect(ownBuild({})).toBeNull();
    for (const name of Object.keys(OFFICIAL)) expect(ownBuild({ ...OFFICIAL, [name]: '' }), name).toBeNull();
    expect(ownBuild({ ...OFFICIAL, HUB_IMAGE: `ghcr.io/mallory/tilee-hub@${DIGEST}` })).toBeNull();
    expect(ownBuild({ ...OFFICIAL, HUB_IMAGE: `ghcr.io/andretheile/tilee-workspace@${DIGEST}` })).toBeNull();
  });

  it('says that it is changed when it was built from another repository, whatever else it names', () => {
    expect(ownBuild({ BUILD_SOURCE: 'https://git.example.org/ann/tilee' })).toBe('changed');
    expect(ownBuild({ ...OFFICIAL, BUILD_SOURCE: 'https://github.com/ann/tilee' })).toBe('changed');
  });

  it('refuses values of another form, by the setting\'s name', () => {
    expect(() => ownBuild({ BUILD_RELEASE: 'latest' })).toThrow(/BUILD_RELEASE must be a version tag/);
    for (const image of ['ghcr.io/andretheile/tilee-hub:0.6.0', `ghcr.io/andretheile/tilee-hub@${DIGEST.slice(0, 20)}`, DIGEST]) expect(() => ownBuild({ HUB_IMAGE: image }), image).toThrow(/HUB_IMAGE must be an image with its checksum/);
  });
});
