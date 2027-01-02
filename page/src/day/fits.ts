// What must fit: the person's rules and the proposals that wait, as the hub has them.

import { ask, kept, type FitPress } from '../server/index.ts';

export const fits = kept('GET /api/rules');

async function press(id: string, body: FitPress): Promise<void> {
  await ask('PATCH /api/rules/{id}', { id, body });
  await fits.load();
}

/** The person's "Watch this" at a proposed rule: from now on the hub watches it, in place of the one it was proposed for. */
export const watchRule = (id: string): Promise<void> => press(id, { watch: true });

/** Switches a watched rule on or off. */
export const switchRule = (id: string, on: boolean): Promise<void> => press(id, { on });

/** Deletes a rule, or turns a proposed one down. */
export async function deleteRule(id: string): Promise<void> {
  await ask('DELETE /api/rules/{id}', { id });
  fits.change((all) => ({ rules: all.rules.filter((rule) => rule.id !== id) }));
}
