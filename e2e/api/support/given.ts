// Files and pictures that a workspace gives to its person, as its runner sends them (bin/board file give)
// and as the page gets them.

import { aMessage } from './account-file.ts';
import type { ChatResponse, GivenFileRef } from './types.ts';
import type { Answer, RequestInit, World } from './world.ts';

export interface Given {
  name: string;
  /** For a picture of a tile: the tile and the key that its page finds the picture by. */
  widget?: string;
  key?: string;
}

/** The headers of a file on its way, and what the runner says about it. */
export function givenHeaders({ name, widget, key }: Given, bytes: number | null): Record<string, string> {
  return {
    'content-type': 'application/octet-stream',
    'x-file-name': encodeURIComponent(name),
    ...(bytes === null ? {} : { 'content-length': String(bytes) }),
    ...(widget ? { 'x-file-widget': widget } : {}),
    ...(key ? { 'x-file-key': key } : {}),
  };
}

/** The workspace of `handle` (or that of a token) gives this file. */
export function give(world: World, handle: string, bytes: Uint8Array, given: Given): Promise<Answer<any>> {
  return world.api('POST', '/api/workspace/files', { token: handle, raw: bytes as RequestInit['raw'], headers: givenHeaders(given, bytes.byteLength) });
}

/** The address of a tile's picture in its document, which stands at `address`; null when the document has none by that key. */
export async function pictureIn(world: World, address: string, key: string): Promise<string | null> {
  const found = /"pictures":(\{[^}]*\})/.exec(await (await world.widget(address)).text());
  return found ? ((JSON.parse(found[1]!) as Record<string, string>)[key] ?? null) : null;
}

/** The same for a tile on the person's own board. */
export async function ownPicture(world: World, handle: string, widget: string, key: string): Promise<string | null> {
  const { widgets } = (await world.api('GET', '/api/board?view=published', { as: handle })).body;
  return pictureIn(world, widgets[widget].url, key);
}

/** The assistant names these files (`file:…`) in an answer; the chat's files as the person's page gets them now. */
export async function inChat(world: World, handle: string, refs: string[], at = new Date()): Promise<GivenFileRef[]> {
  world.file(handle).keep(null, aMessage(`Here: ${refs.join(', ')}`, { id: `msg-${refs[0]!.slice(5)}`, at: at.toISOString() }));
  return chatFiles(world, handle, refs[0]!);
}

/** The files of that answer once more, as the page gets them now. */
export async function chatFiles(world: World, handle: string, firstRef: string): Promise<GivenFileRef[]> {
  const { messages } = (await world.api<ChatResponse>('GET', '/api/chat?conversation=assistant', { as: handle })).body;
  return messages.find((message) => message.id === `msg-${firstRef.slice(5)}`)!.files!;
}
