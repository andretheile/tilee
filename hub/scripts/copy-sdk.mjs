// The widget SDK is plain JavaScript read at runtime, so the build copies it next to the compiled hub.
import fs from 'node:fs';

const from = new URL('../src/sdk/widget-sdk.js', import.meta.url);
const to = new URL('../dist/sdk/widget-sdk.js', import.meta.url);
fs.mkdirSync(new URL('.', to), { recursive: true });
fs.copyFileSync(from, to);
