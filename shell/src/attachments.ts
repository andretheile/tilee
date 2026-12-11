// Files attached to a chat message, the page's part: each file goes to the hub
// on its own as soon as it is attached, with its progress, and a picture gets a small preview that
// this page makes itself by drawing it to a canvas. The message then names the uploads.

import type { UploadResponse, UploadsResponse } from '@tilee/hub/shared';
import { errorSentence, HubError } from './client.ts';
import { formatFixed, t } from './i18n/index.ts';

/** The limits of a message's files, as the page holds them before the hub has said its own. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_FILES = 5;
/** A preview's data URL has at most this many characters (the hub's check, uploads.ts). */
const PREVIEW_MAX_CHARS = 64 * 1024;
/** The longest side of a preview, in pixels. */
const PREVIEW_SIDE = 320;

/** A file attached to the message being written. */
export interface PendingFile {
  key: string;
  name: string;
  size: number;
  type: string;
  state: 'uploading' | 'ready' | 'failed';
  /** 0 to 1 while it uploads. */
  progress: number;
  /** The hub's id, once it is there. */
  id: string | null;
  /** A picture's preview, made here; null for any other file or a picture the browser cannot draw. */
  preview: string | null;
  /** Why it did not upload, in plain words. */
  error: string | null;
}

/** "312 KB", "4.2 MB". */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb < 10 ? formatFixed(mb, 1) : Math.round(mb)} MB`;
}

/** Why files cannot be attached now, in plain words (GET /api/chat/uploads), or null. */
export function unavailableText(reason: UploadsResponse['reason']): string | null {
  switch (reason) {
    case 'not_protected':
      return t('Files can be attached once your workspace runs with separate users. Your administrator can update it.');
    case 'no_file_space':
      return t('Your workspace has no file space yet, so files cannot be attached. Its runner needs an update.');
    case 'over_allowance':
      return t('Your workspace is over its allowance for files and the database. Make room before you attach files.');
    case 'workspace_offline':
      return t('Your workspace is offline. Files can be attached once it is running again.');
    default:
      return null;
  }
}

/** An upload's refusal, in plain words. */
export function uploadErrorText(error: unknown): string {
  if (error instanceof HubError) {
    switch (error.code) {
      case 'too_large':
        return t('Larger than {size}, so it cannot be attached.', { size: sizeText(MAX_FILE_BYTES) });
      case 'uploads_full':
        return t('Too many files wait for your workspace already. Send what is attached first.');
      case 'not_protected':
      case 'no_file_space':
      case 'over_allowance':
      case 'workspace_offline':
        return unavailableText(error.code) ?? error.message;
      case 'upload_incomplete':
        return t('It did not arrive whole. Remove it and attach it again.');
      default:
        return errorSentence(error);
    }
  }
  return t("It could not be sent: can't reach the hub. Remove it and attach it again.");
}

/**
 * Sends one file to the hub (POST /api/chat/uploads): its bytes as the body, its name percent-encoded
 * in X-Upload-Name, its type in Content-Type. XMLHttpRequest, for the progress of the upload.
 */
export function uploadFile(file: File, onProgress: (share: number) => void): { done: Promise<UploadResponse>; abort: () => void } {
  const request = new XMLHttpRequest();
  const done = new Promise<UploadResponse>((resolve, reject) => {
    request.open('POST', '/api/chat/uploads');
    request.setRequestHeader('X-Upload-Name', encodeURIComponent(file.name || 'file'));
    request.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    request.setRequestHeader('Accept', 'application/json');
    request.responseType = 'text';
    request.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(Math.min(1, event.loaded / event.total));
    };
    request.onload = () => {
      let body: unknown = null;
      try {
        body = JSON.parse(request.responseText);
      } catch {
        body = null;
      }
      if (request.status === 201 && body) return resolve(body as UploadResponse);
      const failure = (body as { error?: { code?: string; message?: string } } | null)?.error;
      reject(new HubError(failure?.message ?? t('The hub answered {status}', { status: String(request.status) }), failure?.code ?? 'error', request.status));
    };
    request.onerror = () => reject(new Error('unreachable'));
    request.onabort = () => reject(new DOMException('aborted', 'AbortError'));
    request.send(file);
  });
  return { done, abort: () => request.abort() };
}

/** Whether the page makes a preview of this file: a picture the browser draws, never SVG. */
function wantsPreview(file: { type: string }): boolean {
  return /^image\//.test(file.type) && file.type !== 'image/svg+xml';
}

/**
 * A small preview of a picture: drawn to a canvas of at most 320 pixels on its
 * longer side and taken as a JPEG of at most 64 KB, smaller and plainer until it fits. Null when the
 * browser cannot draw it.
 */
export async function makePreview(file: File): Promise<string | null> {
  if (!wantsPreview(file)) return null;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return null;
  }
  try {
    for (const side of [PREVIEW_SIDE, 200, 120]) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d');
      if (!context) return null;
      // A white ground for a picture with transparency, which a JPEG cannot hold.
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.82, 0.65, 0.5]) {
        const url = canvas.toDataURL('image/jpeg', quality);
        if (url.startsWith('data:image/jpeg;base64,') && url.length <= PREVIEW_MAX_CHARS) return url;
      }
    }
    return null;
  } finally {
    bitmap.close();
  }
}
