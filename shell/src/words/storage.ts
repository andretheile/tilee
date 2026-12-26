// How much something takes, in the page's words.

import { formatFixed, formatNumber } from '../i18n/index.ts';

/** A whole number as Math.round writes it, in the page's digits: no grouping. */
function whole(value: number): string {
  return formatNumber(Math.round(value), { useGrouping: false });
}

/** "3.2 MB", "180 MB" ("3,2 MB" in German): how much widget data takes, for one line of the settings. */
export function megabytes(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return `${mb < 10 ? formatFixed(mb, 1) : whole(mb)} MB`;
}

/** "48 KB", "640 MB", "1.2 GB", "8 GB": the file space, the database and its tables. */
export function sizeText(bytes: number): string {
  if (bytes < 1024 * 1024) return `${whole(Math.max(bytes > 0 ? 1 : 0, Math.round(bytes / 1024)))} KB`;
  const gb = bytes / 1024 ** 3;
  if (gb < 1) return megabytes(bytes);
  return `${gb < 10 && !Number.isInteger(gb) ? formatFixed(gb, 1) : whole(gb)} GB`;
}
