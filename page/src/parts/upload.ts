// A file of the person's on its way to the hub, for a message or for a tile that reads it. It goes by XMLHttpRequest, which
// tells how far it is.

import { t } from '../i18n/index.ts';
import { HubError } from '../server/index.ts';

/** The file as the hub keeps it until the workspace has it. */
export interface Uploaded {
  id: string;
  name: string;
  size: number;
  type: string;
}

/**
 * Sends one file to the hub (`POST /api/chat/uploads`): its bytes as the body, its name percent-encoded in X-Upload-Name,
 * its type in Content-Type. `abort` ends it, and `done` then rejects with an AbortError.
 */
export function uploadFile(file: File, onProgress: (share: number) => void = () => {}): { done: Promise<Uploaded>; abort: () => void } {
  const request = new XMLHttpRequest();
  const done = new Promise<Uploaded>((resolve, reject) => {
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
      if (request.status === 201 && body) return resolve(body as Uploaded);
      const failure = (body as { error?: { code?: string; message?: string } } | null)?.error;
      reject(new HubError(failure?.message ?? t('The server answered with {status}', { status: String(request.status) }), failure?.code ?? 'error', request.status));
    };
    request.onerror = () => reject(new Error('unreachable'));
    request.onabort = () => reject(new DOMException('aborted', 'AbortError'));
    request.send(file);
  });
  return { done, abort: () => request.abort() };
}
