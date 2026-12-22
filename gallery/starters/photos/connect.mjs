#!/usr/bin/env node
// The photos tile's connect script, "Connect an album": asks for the link of an iCloud shared album,
// reads the album once, keeps the link and fetches the first photos. The work is in refresh.mjs
// beside it.

import { connect, main } from './refresh.mjs';

await main('connect', connect);
