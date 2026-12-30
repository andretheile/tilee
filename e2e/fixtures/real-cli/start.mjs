#!/usr/bin/env node
// Starts the real program of an agent with a stand-in for its vendor's model (model.mjs) in place of the
// vendor. It is called by the program's name and stands in front of it on the search path. The model listens
// in this process, as nobody but the agent's own user reaches what that user listens on, and ends with it.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { listen } from './model.mjs';

const name = path.basename(process.argv[1]);
const args = process.argv.slice(2);
const address = `http://127.0.0.1:${await listen()}`;
const KEY = 'not-a-key';

/** How each program is told of another model than its vendor's: by its settings for one's own provider. */
const AGENTS = {
  codex: {
    args: Object.entries({
      model: 'gpt-5.5',
      model_provider: 'stand-in',
      'model_providers.stand-in.name': 'stand-in',
      'model_providers.stand-in.base_url': `${address}/v1`,
      'model_providers.stand-in.wire_api': 'responses',
      'model_providers.stand-in.requires_openai_auth': false,
      'model_providers.stand-in.supports_websockets': false,
    }).flatMap(([key, value]) => ['-c', `${key}=${JSON.stringify(value)}`]),
  },
  copilot: {
    args: ['--model', 'gpt-5.5'],
    env: { COPILOT_PROVIDER_BASE_URL: `${address}/v1`, COPILOT_PROVIDER_TYPE: 'openai', COPILOT_PROVIDER_WIRE_API: 'responses', COPILOT_PROVIDER_API_KEY: KEY },
  },
  agy: { env: { AGY_LLM_GATEWAY_URL: address, AGY_LLM_GATEWAY_WIRE_PROTOCOL: 'openai', AGY_LLM_GATEWAY_API_KEY: KEY } },
  opencode: {
    // What it is told in its environment is the runner's, so this is a file beside it.
    prepare: () => {
      const settings = { baseURL: `${address}/v1`, apiKey: KEY };
      const models = { 'stand-in': { capabilities: { tools: true, input: ['text'], output: ['text'] }, limit: { context: 100_000, output: 10_000 } } };
      const providers = { 'stand-in': { package: '@opencode/ai/providers/openai-compatible', settings, models } };
      fs.writeFileSync(`${process.env.HOME}/stand-in.json`, JSON.stringify({ model: 'stand-in/stand-in', providers }));
    },
    env: { OPENCODE_CONFIG: `${process.env.HOME}/stand-in.json` },
  },
  grok: {
    // It reads this from its home only, which is made anew before every run.
    prepare: () => {
      const settings = ['[model.stand-in]', 'model = "stand-in"', `base_url = "${address}/v1"`, `api_key = "${KEY}"`, '[models]', 'default = "stand-in"', ''];
      fs.mkdirSync(`${process.env.HOME}/.grok`, { recursive: true });
      fs.writeFileSync(`${process.env.HOME}/.grok/config.toml`, settings.join('\n'));
    },
  },
};

// It asks its vendor who is signed in. The others only look into their file, which the image has.
if (name === 'grok' && args[0] === 'whoami') {
  console.log(JSON.stringify({ isAuthenticated: true }));
  process.exit();
}

const agent = AGENTS[name];
agent.prepare?.();
const program = spawn(`/usr/local/bin/${name}`, [...(agent.args ?? []), ...args], { stdio: 'inherit', env: { ...process.env, ...agent.env } });
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => program.kill(signal));
program.on('exit', (code, signal) => process.exit(code ?? 128 + (signal ? 15 : 0)));
