// What the frames of the tiles on the person's own page read and write through (WidgetFrame.tsx).

import { changeLost, ensureData, expectData, query, subscribeData, whenWorkspaceBack } from './data.ts';
import { runAction } from './actions.ts';
import type { DataSource } from './data-source.ts';
import { heardUnseen, setNowLines } from './now-lines.ts';
import { ensurePeople, mark, subscribePeople } from './people.ts';

export const tileSource: DataSource = { ensureData, expectData, subscribeData, query, run: runAction, whenWorkspaceBack, ensurePeople, subscribePeople, mark, setNowLines, heardUnseen, changeLost };
