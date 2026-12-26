import { store } from '../parts/store.ts';

/** The proposal for everyone that is open in the settings of whoever decides them, by its id. A notice opens one. */
export const openProposal = store<string | null>(null);
