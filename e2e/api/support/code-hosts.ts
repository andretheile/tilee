// The two hosts that tiles load libraries from, in the test's network: a script at each, and a module that names
// another.

import { galleryStandIn, type GalleryStandIn } from './gallery-stand-in.ts';

const JSDELIVR = 'cdn.jsdelivr.net';
const CDNJS = 'cdnjs.cloudflare.com';

/** A script at either host, a module, and the module that it names in turn: what the hosts have from the start. */
export const CHART = '/npm/chart.js@4.4.1/dist/chart.umd.min.js';
export const THREE = '/ajax/libs/three.js/r128/three.min.js';
export const MODULE = '/npm/d3@7.9.0/+esm';
export const PART = '/npm/d3-array@3.2.4/+esm';
const HAVE: Record<string, string> = {
  [CHART]: 'window.Chart = { ok: "classic" };\n',
  [THREE]: 'window.THREE = { ok: "hashed" };\n',
  [MODULE]: `import { a } from "${PART}";\nexport const d3 = { ok: "module and " + a };\n`,
  [PART]: 'export const a = "its part";\n',
};

/** The two hosts, which have these scripts. */
export async function codeHosts(): Promise<GalleryStandIn> {
  const hosts = await galleryStandIn([JSDELIVR, CDNJS]);
  for (const [path, text] of Object.entries(HAVE)) hosts.answers.set(path, text);
  return hosts;
}

/** The whole address of a path at the host that has it. */
export const at = (path: string): string => `https://${path.startsWith('/ajax/') ? CDNJS : JSDELIVR}${path}`;
