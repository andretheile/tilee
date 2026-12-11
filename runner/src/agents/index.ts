// The adapters of the coding CLIs, in report order.

import { antigravity } from './antigravity.ts';
import { claude } from './claude.ts';
import { codex } from './codex.ts';
import { copilot } from './copilot.ts';
import { grok } from './grok.ts';
import { opencode } from './opencode.ts';
import type { Adapter, AgentName } from './types.ts';

export const ADAPTERS: Readonly<Record<AgentName, Adapter>> = { claude, codex, grok, antigravity, copilot, opencode };
