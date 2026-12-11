// OpenCode takes nothing from the names a widget's script may use for its own secrets, and none of
// its own variables reaches a command.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { secretNameProblem } from '../src/secrets.ts';
import { RUNNER_DIR } from './helpers.ts';

const EXEC = path.join(RUNNER_DIR, 'exec');
const py = (code: string) => spawnSync('python3', ['-I', '-B', '-c', `import json, sys; sys.path.insert(0, ${JSON.stringify(EXEC)}); import board_exec as b\n${code}`], { encoding: 'utf8' });

describe('a widget\'s secrets named like a provider\'s key reach its script', () => {
  const NAMES = ['OPENROUTER_API_KEY', 'OPENCODE_API_KEY', 'DEEPSEEK_API_KEY', 'GROQ_API_KEY', 'MISTRAL_API_KEY', 'TOGETHER_API_KEY', 'FIREWORKS_API_KEY', 'OLLAMA_HOST', 'OLLAMA_API_KEY', 'LM_STUDIO_HOST'];

  it('the page and the runner take each name, and the exec service hands every one to the script', () => {
    for (const name of NAMES) expect(secretNameProblem(name), name).toBeNull();
    // Grok Build's own key is no secret's name, like the keys of the other agents that have a login here.
    expect(secretNameProblem('XAI_API_KEY')).toBe('a secret name may not start with XAI_');
    const r = py(`print(json.dumps(sorted(b.filter_env('script', {${NAMES.map((n) => `'${n}': 'v'`).join(', ')}, 'WEATHER_KEY': 'w'}))))`);
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout.trim())).toEqual([...NAMES, 'WEATHER_KEY'].sort());
    // OpenCode has no entry of its own among the vendors' variables; the other vendors' keys stay away from it.
    const vendors = py("print(json.dumps(sorted(b.VENDOR)))");
    expect(JSON.parse(vendors.stdout.trim())).not.toContain('opencode');
    const its = py("print(json.dumps(sorted(b.filter_env('opencode', {'ANTHROPIC_API_KEY': 'a', 'OPENAI_API_KEY': 'o', 'GEMINI_API_KEY': 'g', 'MISTRAL_API_KEY': 'm'}))))");
    expect(JSON.parse(its.stdout.trim())).toEqual(['MISTRAL_API_KEY']);
  });

  it('for OpenCode, no OPENCODE_ variable reaches a command', () => {
    const r = py([
      "env = {'PATH': '/usr/bin', 'OPENCODE_PERMISSION': '{}', 'OPENCODE_PID': '7', 'OPENCODE_SERVER_PASSWORD': 'x', 'OPENCODE_CONFIG_CONTENT': '{}', 'OPENCODE': '1', 'AGENT': '1'}",
      "print(json.dumps(sorted(b.filter_env('quiet', b.without_shim(env, '/opt/board/shim', [])))))",
      "print(json.dumps(sorted(b.filter_env('work', b.without_shim(env, '/opt/board/shim', [])))))",
    ].join('\n'));
    expect(r.status, r.stderr).toBe(0);
    for (const line of r.stdout.trim().split('\n')) expect(JSON.parse(line)).toEqual(['AGENT', 'OPENCODE', 'PATH']);
  });
});

