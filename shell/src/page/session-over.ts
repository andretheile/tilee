// Whether an answer of the hub says that it knows this browser no more, for each page that has a session.

import { HubError } from '../server/index.ts';

/** The answers of a step that asks for the password: a 401 that says nothing of the session. */
const PASSWORD_STEP_REFUSALS = new Set(['bad_credentials', 'confirmation_required', 'bad_passkey']);

export const isSessionOver = (error: unknown): boolean => error instanceof HubError && error.status === 401 && !PASSWORD_STEP_REFUSALS.has(error.code);
