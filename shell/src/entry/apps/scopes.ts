// What an app of a person's own can be let do.

import type { AppScope } from '../../server/index.ts';

/**
 * What a person may let an app of their own have: reading the board,
 * changing it, and messaging their assistant.
 */
export const APP_SCOPES: readonly AppScope[] = ['board:read', 'board:write', 'board:assistant'];
