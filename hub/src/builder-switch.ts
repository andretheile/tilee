// Accounts without the builder: an administrator switches a person's builder off or on. Off, the hub
// starts no builder run for that person (chat-api.ts refuses the message, chat.ts cancels one that
// waited), stops the one that runs and cancels those that wait, also in the page accounts the person
// acts for; their assistant is told (chat.ts, NO_BUILDER_LINE). On again, everything is as it was:
// the builder conversation, its agent session and the workspace were never touched.

import type { ServerParts } from './context.ts';
import type { EventBus } from './events.ts';

/** The hub's words when the builder is refused, for scripts and the agent; the page has its own sentence for `builder_off`. */
export const BUILDER_OFF_MESSAGE = 'the builder is switched off for this account by an administrator of this server; write to the assistant instead';

/**
 * Switches `handle`'s builder on or off. Off stops the person's running builder runs and cancels
 * their waiting builder messages, in their own account and in the page accounts they manage. The
 * person's open pages, theirs and those acting for a page account of theirs, hear `builder` and load
 * `/api/me` again.
 */
export function setBuilder(server: ServerParts, bus: EventBus, handle: string, on: boolean): { ok: true; changed: boolean } | { ok: false; reason: 'not_found' | 'not_a_person' } {
  const result = server.accounts.setBuilderOff(handle, !on);
  if (result === 'not_found' || result === 'not_a_person') return { ok: false, reason: result };
  const pageAccounts = server.accounts.managedBy(handle).map((a) => a.id);
  // Also when it was off already: whatever got past it meanwhile goes.
  if (!on) server.chat.builderSwitchedOff(handle, pageAccounts);
  if (result === 'changed') for (const account of [handle, ...pageAccounts]) bus.publish(account, { event: 'builder', data: {} });
  return { ok: true, changed: result === 'changed' };
}
