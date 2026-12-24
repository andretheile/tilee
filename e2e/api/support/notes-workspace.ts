// A workspace with notes for the hub's tests: its files are in memory, and the runner's own code answers
// the hub's questions about them (e2e/support/fake-notes.ts), so that what is shown to somebody else is
// tested against what a real workspace says.

import { FakeNotes } from '../../support/fake-notes.ts';
import { waitFor } from './wait.ts';
import type { EventStream } from './wire.ts';
import type { World } from './world.ts';

export interface NotesWorkspace extends FakeNotes {
  /** Its runner's stream, with every question it was asked. */
  stream: EventStream;
  /** The questions of this kind it was asked so far. */
  asked(type: string): Record<string, any>[];
  /** Waits until it has answered every question it was asked so far. */
  answered(): Promise<void>;
  /** The workspace goes to sleep, or away: its files stay as they are. */
  close(): void;
}

/** Connects a workspace of `handle` that holds these files, and answers for it until it is closed. */
export async function notesWorkspace(world: World, handle: string, files: Record<string, string> | Map<string, string>): Promise<NotesWorkspace> {
  const notes = new FakeNotes(files instanceof Map ? Object.fromEntries(files) : files, async (route, body) => (await world.api('POST', route, { token: handle, body })).body);
  const stream = await world.runner(handle);
  let next = 0;
  const answers = new Set<Promise<void>>();
  const triggers = () => stream.events.filter((e) => e.event === 'trigger').map((e) => e.data as Record<string, any> & { id: string; type: string });
  const timer = setInterval(() => {
    const all = triggers();
    while (next < all.length) {
      const trigger = all[next++]!;
      if (!notes.takes(trigger.type)) continue;
      const answer = notes.answer(trigger).finally(() => answers.delete(answer));
      answers.add(answer);
    }
  }, 2);
  return Object.assign(notes, {
    stream,
    asked: (type: string) => triggers().filter((trigger) => trigger.type === type),
    answered: () => waitFor(() => next === triggers().length && answers.size === 0).then(() => {}),
    close: () => {
      clearInterval(timer);
      stream.close();
    },
  });
}

/** A page of notes as a file. */
export const notePage = (id: string, title: string, about: string, ...facts: string[]): string => `---\nid: ${id}\ntitle: ${title}\nkind: plan\n---\n${about ? `${about}\n\n` : ''}${facts.map((fact) => `- ${fact}`).join('\n')}\n`;
