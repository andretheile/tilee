// Types of gallery/shared.mjs for the hub's TypeScript (its tests import it).
import type { FolderCheck } from '../hub/src/gallery-idea.ts';

export declare const GALLERY_DIR: string;
export declare const SHARED_DIR: string;
export declare const GALLERY_OWN: string[];

export interface GallerySource {
  repository: string;
  commit: string;
}

export declare function readSource(dir: string): { source: GallerySource | null; fault: string | null };
export declare function sourceText(source: GallerySource): string;
export declare function topFaults(dir: string, mode: 'copy' | 'checkout' | 'published' | 'publish'): string[];
export declare function checkFolder(dir: string, mode: 'copy' | 'checkout' | 'published'): FolderCheck;
export declare function playbookCommands(text: string): string[];
export declare function playbookNotices(result: Pick<FolderCheck, 'ideas'>): string[];
export declare function writeIndex(dir: string, out?: string): FolderCheck & { written: boolean };
export declare function pull(checkout: string, options?: { into?: string; repository?: string }): (FolderCheck & { commit: string }) | { faults: string[]; notes: string[]; commit?: undefined };
