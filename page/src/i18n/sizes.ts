import { formatFixed } from './index.ts';

/** A file's size: "312 KB", "4.2 MB". */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb < 10 ? formatFixed(mb, 1) : Math.round(mb)} MB`;
}
