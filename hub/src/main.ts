// Entry point: `pnpm dev` runs this with --dev, `pnpm start` runs the built copy.

import fs from 'node:fs';
import path from 'node:path';
import { hubDbPath } from './accounts.ts';
import { adminCommandHint } from './admin-commands.ts';
import { loadConfig, LOCAL_USER } from './config.ts';
import { createHub } from './hub.ts';
import { OPERATOR_TEXT_SPECS } from './operator-texts.ts';
import { ProvisionerSocketError } from './provisioner-api.ts';

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    console.error(`Configuration error: ${(error as Error).message}`);
    process.exit(1);
  }
  // A tile's libraries are fetched from the two code hosts themselves.
  const hub = createHub(config, { libraryFetch: 'hosts' });

  try {
    await hub.start();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (error instanceof ProvisionerSocketError) {
      // With PROVISIONER_SOCKET set, a hub that cannot listen there does not start.
      console.error(error.message);
    } else if (code === 'EADDRINUSE') {
      console.error(`Port already in use. Set PORT and WIDGET_PORT (now ${config.port} and ${config.widgetPort}).`);
    } else {
      console.error(error);
    }
    await hub.close().catch(() => {});
    process.exit(1);
  }

  const lines = [
    `${config.appName} hub, ${config.mode} mode${config.dev ? ' (dev)' : ''}`,
    `  Board      ${config.publicOrigin}`,
    `  Widgets    ${config.widgetOrigin}`,
  ];
  if (config.mode === 'local') {
    const workspace = config.workspaces[LOCAL_USER] ?? '';
    lines.push(`  Workspace  ${workspace}${fs.existsSync(workspace) ? '' : '  (missing: run "pnpm dev:init")'}`);
  }
  lines.push(`  Data       ${config.dataDir}`);
  if (config.mode === 'server') {
    const users = hub.context.server?.accounts.users().length ?? 0;
    lines.push(`  Accounts   ${hubDbPath(config.dataDir)} (${users} ${users === 1 ? 'user' : 'users'})`);
    if (users === 0) lines.push(`  No users yet: create an invite with "${adminCommandHint('invite', { hubDir: path.dirname(import.meta.dirname) })}"`);
  }
  if (config.host !== '127.0.0.1') lines.push(`  Bound to   ${config.host}`);
  const metricsAddr = hub.metricsAddress();
  if (metricsAddr) lines.push(`  Metrics    http://${metricsAddr.host}:${metricsAddr.port}/metrics`);
  if (config.extraHosts.length) lines.push(`  Also host  ${config.extraHosts.join(', ')}`);
  if (config.trustedProxies.length) lines.push(`  Proxies    ${config.trustedProxies.join(', ')}`);
  if (config.clientAddressHeader) lines.push(`  Client     address from ${config.clientAddressHeader}, from those proxies only`);
  if (config.mode === 'server' && config.provisionerSocket) lines.push(`  Provision  ${config.provisionerSocket} (the provisioner's socket)`);
  // Where mail goes out; the operator's texts.
  if (config.mail) lines.push(`  Mail       ${config.mail.host}:${config.mail.port} (${config.mail.tls}), from ${config.mail.from.address.display}`);
  for (const spec of OPERATOR_TEXT_SPECS) {
    const file = spec.file(config);
    if (file) lines.push(`  ${spec.banner} ${file}`);
  }
  console.log(lines.join('\n'));

  let stopping = false;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    const force = setTimeout(() => process.exit(0), 3000);
    force.unref();
    void hub.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

void main();
