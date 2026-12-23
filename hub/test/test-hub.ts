// The hub as the tests make it: as the server does, but every account gets the number that `idFor` has for
// its handle.

import type { HubConfig } from '../src/config.ts';
import { createHub as createHubOf, type Hub, type HubOptions } from '../src/hub.ts';
import { idFor } from './helpers.ts';

export function createHub(config: HubConfig, options: HubOptions = {}): Hub {
  return createHubOf(config, { newAccountId: idFor, ...options });
}
