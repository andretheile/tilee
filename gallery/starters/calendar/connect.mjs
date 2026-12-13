#!/usr/bin/env node
// The calendar tile's connect script, "Add a calendar": asks for a calendar's private iCal address
// and a name, reads the calendar once and keeps both. The work is in refresh.mjs beside it.

import { add, main } from './refresh.mjs';

await main('add', add);
