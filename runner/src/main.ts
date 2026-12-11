#!/usr/bin/env node
// Entry point of the workspace container.

import { runApp } from './app.ts';
import { createLogger, errorText } from './log.ts';

const log = createLogger();

// A bad file or a failed upload is handled where it happens; these are the last line of defence.
process.on('unhandledRejection', (reason) => {
  log.error('runner.unhandled-rejection', { error: errorText(reason) });
});
process.on('uncaughtException', (error) => {
  log.error('runner.crash', { error: errorText(error), stack: error.stack?.split('\n').slice(1, 4).join(' | ') });
  process.exit(1);
});

runApp({ log }).then(
  (code) => process.exit(code),
  (error: unknown) => {
    log.error('runner.crash', { error: errorText(error) });
    process.exit(1);
  },
);
