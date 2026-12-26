// The files attached to the message that is being written, for each conversation: a file goes to the hub on its own as soon
// as it is attached, and a picture gets a small preview that this page makes itself by drawing it to a canvas. The message
// then names those that arrived. They are there as long as the chat is open.

import { useRef, useState } from 'react';
import { errorSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { sizeText } from '../i18n/sizes.ts';
import { uploadFile } from '../parts/upload.ts';
import { HubError } from '../request.ts';
import type { Conversation, Uploads } from '../server/index.ts';

/** At most this much per file, and this many files per message. */
const UPLOAD_MAX_BYTES = 25 * 1024 * 1024;
export const UPLOADS_PER_MESSAGE = 5;
/** A picture's preview that the page made, at most this many characters as a data URL (64 KB). */
const UPLOAD_PREVIEW_MAX_CHARS = 64 * 1024;

/** The longest side of a preview, in pixels. */
const PREVIEW_SIDE = 320;

export interface AttachedFile {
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

/** Why files cannot be attached now, in plain words (GET /api/chat/uploads), or null. */
export function unavailableText(reason: Uploads['reason']): string | null {
  switch (reason) {
    case 'not_protected':
      return t('You can attach files once this server is updated. Ask your administrator.');
    case 'no_file_space':
      return t('You can attach files once this server is updated. Ask your administrator.');
    case 'over_allowance':
      return t('Your space for files and the database is full. Make room before you attach files.');
    case 'workspace_offline':
      return t('Your AI is offline. You can attach files once it is back.');
    default:
      return null;
  }
}

const tooLarge = () => t('Larger than {size}, so it cannot be attached.', { size: sizeText(UPLOAD_MAX_BYTES) });

/** An upload's refusal, in plain words. */
function uploadErrorText(error: unknown): string {
  if (error instanceof HubError) {
    switch (error.code) {
      case 'too_large':
        return tooLarge();
      case 'uploads_full':
        return t('Too many files are waiting already. Send what is attached first.');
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
  return t("It could not be sent: can't reach the server. Remove it and attach it again.");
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
async function makePreview(file: File): Promise<string | null> {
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
        if (url.startsWith('data:image/jpeg;base64,') && url.length <= UPLOAD_PREVIEW_MAX_CHARS) return url;
      }
    }
    return null;
  } finally {
    bitmap.close();
  }
}

export interface Attachments {
  of: (conversation: Conversation) => readonly AttachedFile[];
  /** Attaches files to the message of a conversation; says why some were not, or null. */
  attach: (conversation: Conversation, files: readonly File[]) => string | null;
  /** Takes files from it, also ones that are still on their way. */
  remove: (conversation: Conversation, keys: readonly string[]) => void;
}

const NONE: readonly AttachedFile[] = [];
let count = 0;

export function useAttachments(): Attachments {
  const [files, setFiles] = useState<Readonly<Record<Conversation, readonly AttachedFile[]>>>({});
  const latest = useRef(files);
  const aborts = useRef(new Map<string, () => void>());
  const change = (conversation: Conversation, to: (files: readonly AttachedFile[]) => readonly AttachedFile[]) => {
    latest.current = { ...latest.current, [conversation]: to(latest.current[conversation] ?? NONE) };
    setFiles(latest.current);
  };
  const goes = (conversation: Conversation, key: string, file: File) => {
    const update = (what: Partial<AttachedFile>) => change(conversation, (all) => all.map((one) => (one.key === key ? { ...one, ...what } : one)));
    const { done, abort } = uploadFile(file, (share) => update({ progress: share }));
    aborts.current.set(key, abort);
    void makePreview(file).then((preview) => preview && update({ preview }));
    void done
      .then(
        ({ id }) => update({ state: 'ready', id, progress: 1 }),
        (failure: unknown) => {
          if (!(failure instanceof DOMException && failure.name === 'AbortError')) update({ state: 'failed', error: uploadErrorText(failure) });
        },
      )
      .finally(() => aborts.current.delete(key));
  };
  return {
    of: (conversation) => files[conversation] ?? NONE,
    attach: (conversation, list) => {
      const room = Math.max(0, UPLOADS_PER_MESSAGE - (latest.current[conversation]?.length ?? 0));
      const added = list.slice(0, room).map((file) => ({ file, key: `file-${++count}`, isTooLarge: file.size > UPLOAD_MAX_BYTES }));
      change(conversation, (all) => [
        ...all,
        ...added.map(({ file, key, isTooLarge }): AttachedFile => ({
          key,
          name: file.name || 'file',
          size: file.size,
          type: file.type || 'application/octet-stream',
          state: isTooLarge ? 'failed' : 'uploading',
          progress: 0,
          id: null,
          preview: null,
          error: isTooLarge ? tooLarge() : null,
        })),
      ]);
      for (const { file, key, isTooLarge } of added) if (!isTooLarge) goes(conversation, key, file);
      return list.length > room
        ? t('At most {max} files per message: one was not attached.|At most {max} files per message: {n} were not attached.', { n: list.length - room, max: UPLOADS_PER_MESSAGE })
        : null;
    },
    remove: (conversation, keys) => {
      for (const key of keys) aborts.current.get(key)?.();
      change(conversation, (all) => all.filter((one) => !keys.includes(one.key)));
    },
  };
}
