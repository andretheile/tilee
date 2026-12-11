// Which galleries a hub follows: the administrator's settings, read
// once at start. Nothing a person, an agent, a workspace or a gallery sends adds one.
//
//   GALLERIES             a list, separated by commas, of `product` (the product's own gallery) and
//                         https addresses of other galleries; unset or empty means `product`; the
//                         word `none` means none, and then no idea of any gallery is shown, the
//                         build's included. At most GALLERY_LIMITS.galleries.
//   PRODUCT_GALLERY_URL   where the product's own gallery is published; empty (the default) means
//                         the build's copy alone. It is fetched only while `product` is followed.
//
// An address is https, with a host, and no credentials, query or fragment; its path is the gallery's
// folder, where index.json is. Each gallery has a short id that stays the same as long as its address
// does: `product`, or `g` and the first ten hexadecimal digits of the SHA-256 of its address as the
// hub writes it (`https://<host>[:<port>]<path>`, the host in lower case, without a slash at the end).

import { createHash } from 'node:crypto';
import { galleryAddressProblem } from './gallery-fetch.ts';
import { GALLERY_LIMITS } from './gallery-idea.ts';
import { PRODUCT_GALLERY } from './shared/types.ts';

export interface GallerySetting {
  /** `product`, or `g` and ten hexadecimal digits. */
  id: string;
  /** The gallery's folder (no slash at the end); null for the product's own without PRODUCT_GALLERY_URL. */
  url: string | null;
  /** What the page shows of another gallery: its host; null for the product's own. */
  host: string | null;
}

/** An address as the hub writes it, or the reason it is not one a gallery may have. */
function galleryAddress(raw: string, setting: string): { url: string; host: string } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${setting}: "${raw.slice(0, 200)}" is not an address; a gallery is an https address such as https://ideas.example.org/gallery`);
  }
  const problem = galleryAddressProblem(url);
  if (problem) throw new Error(`${setting}: "${raw.slice(0, 200)}" cannot be a gallery: ${problem}`);
  const pathname = url.pathname.replace(/\/+$/, '');
  return { url: `https://${url.host}${pathname}`, host: url.hostname };
}

/** A gallery's id by its address (as galleryAddress writes it). */
export function galleryId(url: string): string {
  return `g${createHash('sha256').update(url).digest('hex').slice(0, 10)}`;
}

/** GALLERIES and PRODUCT_GALLERY_URL, as the hub follows them; refuses to start on anything else. */
export function parseGalleries(value: string | undefined, productValue: string | undefined): GallerySetting[] {
  const productRaw = (productValue ?? '').trim();
  const product = productRaw ? galleryAddress(productRaw, 'PRODUCT_GALLERY_URL') : null;
  const text = (value ?? '').trim();
  if (text.toLowerCase() === 'none') return [];
  const items = text === '' ? [PRODUCT_GALLERY] : text.split(',').map((item) => item.trim()).filter(Boolean);
  const out: GallerySetting[] = [];
  for (const item of items) {
    if (item.toLowerCase() === 'none') throw new Error('GALLERIES: "none" stands alone; it cannot be named beside galleries');
    if (item.toLowerCase() === PRODUCT_GALLERY) {
      if (out.some((g) => g.id === PRODUCT_GALLERY)) throw new Error('GALLERIES names product twice');
      out.push({ id: PRODUCT_GALLERY, url: product?.url ?? null, host: null });
      continue;
    }
    const address = galleryAddress(item, 'GALLERIES');
    if (product && address.url === product.url) throw new Error(`GALLERIES: ${address.url} is the product's own gallery (PRODUCT_GALLERY_URL); name it as product`);
    const id = galleryId(address.url);
    if (out.some((g) => g.id === id)) throw new Error(`GALLERIES names ${address.url} twice`);
    out.push({ id, url: address.url, host: address.host });
  }
  if (out.length > GALLERY_LIMITS.galleries) throw new Error(`GALLERIES names ${out.length} galleries; a hub follows at most ${GALLERY_LIMITS.galleries}, the product's own counted`);
  return out;
}

/** What the hub follows when a hand-built configuration says nothing: the product's own, from the build. */
export const DEFAULT_GALLERIES: readonly GallerySetting[] = Object.freeze([{ id: PRODUCT_GALLERY, url: null, host: null }]);
