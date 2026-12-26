// The gallery's page and windows, for whoever opens them. What is in them (opened.ts) comes soon after the board.

import { chunk } from '../chunks.ts';
import { LoadingCards } from '../components/Skeleton.tsx';
import { latePart, lateWindow } from '../parts/Late.tsx';

export const loadGallery = chunk(() => import('./opened.ts'));

export const GalleryPage = latePart(loadGallery, (opened) => opened.GalleryPage, { Waits: LoadingCards });
export const ShareCopies = latePart(loadGallery, (opened) => opened.ShareCopies);
export const TileUpdateDialog = lateWindow(loadGallery, (opened) => opened.TileUpdateDialog);
