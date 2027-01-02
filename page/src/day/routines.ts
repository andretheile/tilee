// The person's routines, as the hub has them, and what the person does with them.

import { ask, kept, type Routine, type RoutineAllowed, type RoutineInput, type RoutineWanted } from '../server/index.ts';

export const routines = kept('GET /api/routines');

/** The routine as the hub answered it stands in the list. */
const put = (routine: Routine) => routines.change((all) => ({ ...all, routines: all.routines.map((one) => (one.id === routine.id ? routine : one)) }));

export async function createRoutine(body: RoutineInput): Promise<void> {
  await ask('POST /api/routines', { body });
  await routines.load();
}

export async function updateRoutine(id: string, body: RoutineWanted): Promise<void> {
  const routine = await ask('PATCH /api/routines/{id}', { id, body });
  // Marking one that arranges the board, or goes through the notes, takes the mark from the others: the whole list again.
  if (body.arranges !== undefined || body.tidies !== undefined) await routines.load();
  else put(routine);
}

/** The person's yes to what a run proposed a routine to do instead: exactly what the page showed. */
export const takeChange = (id: string, { title, prompt, schedule, quiet }: RoutineAllowed): Promise<void> => updateRoutine(id, { title, prompt, schedule, quiet });

/** The person's no: the routine goes on as it is. */
export const refuseChange = async (id: string): Promise<void> => put(await ask('DELETE /api/routines/{id}/change', { id }));

export async function deleteRoutine(id: string): Promise<void> {
  await ask('DELETE /api/routines/{id}', { id });
  routines.change((all) => ({ ...all, routines: all.routines.filter((one) => one.id !== id) }));
}

/** Runs a routine now; its answer comes in the assistant's conversation. */
export async function runRoutine(id: string): Promise<void> {
  await ask('POST /api/routines/{id}/run', { id });
  await routines.load();
}
