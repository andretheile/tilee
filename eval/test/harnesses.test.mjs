// What the comparison of harnesses puts between a workspace and a harness, and what it asks of the model's server.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { contextOf, modelName, order } from '../harnesses/compare.mjs';
import { config, line, options, permissions, titled } from '../harnesses/opencode.mjs';

const MODEL = { url: 'http://host.docker.internal:8080/v1', name: 'a-model', context: 65_536, output: 16_384 };
/** What the runner allows a run of the assistant without the internet (crates/runner/src/agents/opencode.rs). */
const RULES = { '*': 'deny', bash: 'allow', external_directory: 'allow', todowrite: 'allow', webfetch: 'deny', websearch: 'deny', doom_loop: 'deny' };

describe('OpenCode in a workspace', () => {
  it('has the rules of the first as the second reads them, the one for everything first', () => {
    assert.deepEqual(permissions(RULES).map(({ action, resource, effect }) => `${action} ${resource} ${effect}`), [
      '* * deny',
      'shell * allow',
      'external_directory * allow',
      'todowrite * allow',
      'webfetch * deny',
      'websearch * deny',
    ]);
  });

  it('has no search of the web in either: the first offers a local model none', () => {
    const effect = (rules) => Object.fromEntries(permissions(rules).map((rule) => [rule.action, rule.effect]));
    const { webfetch, websearch } = effect({ ...RULES, webfetch: 'allow', websearch: 'allow' });
    assert.deepEqual([webfetch, websearch], ['allow', 'deny']);
  });

  it('has the same model in both', () => {
    const [first, second] = [config(1, MODEL, RULES).provider.local, config(2, MODEL, RULES).providers.local];
    assert.equal(first.options.baseURL, MODEL.url);
    assert.equal(second.settings.baseURL, MODEL.url);
    for (const provider of [first, second]) assert.deepEqual(provider.models['a-model'].limit, { context: 65_536, output: 16_384 });
  });

  it('is started in its folder, with a server that ends with the run', () => {
    const run = options(['--format', 'json', '--dir', '/workspace', '--session', 'ses_1', '--model', 'local/a-model', '--variant', 'low']);
    assert.deepEqual(run, { args: ['run', '--standalone', '--format', 'json', '--session', 'ses_1', '--model', 'local/a-model#low'], folder: '/workspace' });
    assert.deepEqual(options(['--format', 'json', '--dir', '/workspace']).args, ['run', '--standalone', '--format', 'json']);
  });

  it('asks the model for no title of a new conversation', () => {
    assert.deepEqual(titled(['run', '--dir', '/workspace']), ['run', '--dir', '/workspace', '--title', 'Tilee']);
    for (const args of [['run', '--title', 'Mine'], ['run', '--session', 'ses_1'], ['--version']]) assert.equal(titled(args), args);
    assert.deepEqual(options(['--dir', '/workspace', '--title', 'Tilee']).args, ['run', '--standalone', '--format', 'json', '--title', 'Tilee']);
  });

  it('says in the words of the first what the second did and what went wrong', () => {
    const used = line({ type: 'tool_use', sessionID: 'ses_1', part: { id: 'call_1', tool: 'shell', state: { status: 'completed', input: { command: 'ls' } } } });
    assert.deepEqual([used.part.callID, used.part.tool, used.part.state.input.command], ['call_1', 'bash', 'ls']);
    assert.deepEqual(line({ type: 'error', error: { type: 'provider', message: 'no answer' } }).error, { name: 'provider', data: { message: 'no answer' } });
    const text = { type: 'text', part: { id: 'p', text: 'Done.' } };
    assert.equal(line(text), text);
  });
});

describe('Hermes in a workspace', () => {
  let place;
  before(() => {
    place = fs.mkdtempSync(path.join(os.tmpdir(), 'tilee-hermes-'));
    // A Hermes that uses one tool, says a word before and after it, and tells what it was made with.
    const files = {
      'hermes/agent/__init__.py': '',
      'hermes/agent/ssl_verify.py': 'def install_truststore():\n    return True\n',
      'hermes/run_agent.py': `
import json
class AIAgent:
    def __init__(self, **given):
        self.given = given
    def run_conversation(self, prompt, conversation_history=None):
        print("a line of its own")
        messages = [*(conversation_history or []), {"role": "user", "content": prompt}]
        self.given["interim_assistant_callback"]("I look.", already_streamed=False)
        wrong = "[wrong]" in prompt
        self.given["tool_complete_callback"]("call_1", "terminal", {"command": "ls"}, json.dumps({"output": "", "exit_code": -1 if wrong else 2, "error": "no shell" if wrong else None}))
        if "[fails]" in prompt:
            return {"messages": messages, "failed": True, "error": "no answer", "final_response": None}
        said = [self.given["enabled_toolsets"], self.given["model"], self.given["reasoning_config"], len(messages), self.given["disabled_toolsets"]]
        return {"messages": [*messages, {"role": "assistant", "content": "Done."}], "failed": False, "final_response": json.dumps(said), "last_prompt_tokens": 12}
`,
      'harness/model.json': JSON.stringify(MODEL),
      'harness/version': '1.1.2\n',
      // The program, with its two folders elsewhere.
      'start.py': `
import importlib.util, pathlib, sys
spec = importlib.util.spec_from_file_location("hermes_in_a_workspace", sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.HERMES, module.HARNESS = [pathlib.Path(sys.argv[2]) / name for name in ("hermes", "harness")]
sys.exit(module.main(sys.argv[3:]))
`,
    };
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(place, name)), { recursive: true });
      fs.writeFileSync(path.join(place, name), text);
    }
  });
  after(() => fs.rmSync(place, { recursive: true, force: true }));

  const program = fileURLToPath(new URL('../harnesses/hermes.py', import.meta.url));
  const start = (args, { input = '', rules = RULES } = {}) =>
    new Promise((resolve) => {
      const env = { PATH: process.env.PATH, HOME: path.join(place, 'home'), OPENCODE_PERMISSION: JSON.stringify(rules), PYTHONDONTWRITEBYTECODE: '1' };
      const child = execFile('python3', [path.join(place, 'start.py'), program, place, ...args], { env }, (error, out) => resolve({ code: error?.code ?? 0, out, lines: out.trim().split('\n').flatMap((said) => (said.startsWith('{') ? [JSON.parse(said)] : [])) }));
      child.stdin.end(input);
    });
  const run = (input, args = [], more = {}) => start(['run', '--format', 'json', '--dir', place, '--model', 'local/a-model', ...args], { input, ...more });

  it('says its version and that it needs no sign-in', async () => {
    assert.equal((await start(['--version'])).out.trim(), '1.1.2');
    assert.match((await start(['auth', 'list'])).out, /1 credentials/);
  });

  it('writes what it says and does as OpenCode does, and nothing else', async () => {
    const { code, out, lines } = await run('Hello');
    assert.equal(code, 0);
    assert.ok(!out.includes('a line of its own'));
    assert.deepEqual(lines.map((said) => said.type), ['step_start', 'text', 'tool_use', 'text', 'step_finish']);
    assert.equal(new Set(lines.map((said) => said.sessionID)).size, 1);
    const [begin, , used, last, end] = lines.map((said) => said.part);
    assert.deepEqual([begin.providerID, begin.modelID], ['local', 'a-model']);
    // A command that ended with another code than 0 is no tool that went wrong.
    assert.deepEqual([used.callID, used.tool, used.state], ['call_1', 'bash', { input: { command: 'ls' }, status: 'completed' }]);
    assert.deepEqual(JSON.parse(last.text), [['terminal', 'todo'], 'a-model', { enabled: true }, 1, ['search']]);
    assert.deepEqual([end.reason, end.tokens.input], ['stop', 12]);
  });

  it('reads pages only where the rules let it, and thinks as hard as it is told', async () => {
    const { lines } = await run('Hello', ['--variant', 'low'], { rules: { ...RULES, webfetch: 'allow' } });
    assert.deepEqual(JSON.parse(lines.at(-2).part.text), [['terminal', 'todo', 'web'], 'a-model', { enabled: true, effort: 'low' }, 1, ['search']]);
  });

  it('goes on with a conversation, and with none that it does not know', async () => {
    const session = (await run('Hello')).lines[0].sessionID;
    const { lines } = await run('And now?', ['--session', session]);
    assert.equal(lines[0].sessionID, session);
    assert.equal(JSON.parse(lines.at(-2).part.text)[3], 3);
    for (const unknown of ['../../etc/passwd', `hermes-${'0'.repeat(32)}`]) {
      const refused = await run('And now?', ['--session', unknown]);
      assert.deepEqual([refused.code, refused.lines.map((said) => said.type)], [1, ['error']]);
    }
  });

  it('says what went wrong with a tool, and with itself', async () => {
    const wrong = (await run('Hello [wrong]')).lines.find((said) => said.type === 'tool_use');
    assert.deepEqual([wrong.part.state.status, wrong.part.state.error], ['error', 'no shell']);
    const { code, lines } = await run('Hello [fails]');
    assert.deepEqual([code, lines.at(-1).error], [1, { name: 'HermesError', data: { message: 'no answer' } }]);
  });
});

describe('the comparison', () => {
  it('begins each repetition with another harness', () => {
    assert.deepEqual([1, 2, 3, 4].map((rep) => order(['a', 'b', 'c'], rep).join('')), ['abc', 'bca', 'cab', 'abc']);
    assert.deepEqual(order(['a'], 2), ['a']);
  });

  it('takes the only model that is there, or the one that is asked for', () => {
    assert.equal(modelName(undefined, [{ id: 'one' }]), 'one');
    assert.equal(modelName('two', [{ id: 'one' }, { id: 'two' }]), 'two');
    assert.throws(() => modelName(undefined, [{ id: 'one' }, { id: 'two' }]), /--model/);
    assert.throws(() => modelName('three', [{ id: 'one' }]), /no model "three"/);
    assert.throws(() => modelName(undefined, [{ id: '/home/me/a model.gguf' }]), /--alias/);
  });

  it('refuses a context that is too small for one of the three', () => {
    const props = (n_ctx) => ({ default_generation_settings: { n_ctx } });
    assert.equal(contextOf(props(65_536)), 65_536);
    assert.throws(() => contextOf(props(49_152)), /--ctx-size 65536/);
    assert.throws(() => contextOf({}), /GET \/props/);
  });
});
