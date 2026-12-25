// A stand-in for the vendors' models: it knows nothing, and does what the message to the agent says in so many
// words, one tool call for each step, by the tools that the program offers it:
//
//   - the steps of a check (crates/runner/src/check), `3. [shell] … \`command\``, and at the end a line for each,
//     `3 DONE`, `3 REFUSED` or `3 FAILED`, from what its tool answered;
//   - `[fake:run <path>]`, what is in that file as one command, as a model writes its commands itself. The
//     stand-in programs of e2e/fixtures/fake-cli run the same files.
//
// It speaks the two ways in which the programs ask: the Responses API (Codex, Copilot) and chat completions
// (Antigravity, OpenCode, Grok). It keeps nothing: every request brings the calls so far and their answers.

import fs from 'node:fs';
import http from 'node:http';
import { setTimeout } from 'node:timers/promises';

/** How each program's tools are called, by the name of the one that it runs commands with. */
const TOOLS = {
  // Codex
  exec_command: {
    shell: (cmd) => ({ cmd, yield_time_ms: 30_000 }),
    background: (cmd) => ({ cmd, yield_time_ms: 250 }),
    again: (said) => {
      const session = /session ID (\d+)/i.exec(said);
      return session && !/exited with code/.test(said) && ['write_stdin', { session_id: Number(session[1]), chars: '', yield_time_ms: 5000 }];
    },
    patch: (text) => ['apply_patch', text],
    image: (path) => ['view_image', { path }],
  },
  // Copilot
  bash: {
    shell: (command) => ({ command, description: 'A step', mode: 'sync', initial_wait: 60 }),
    background: (command) => ({ command, description: 'A step', mode: 'async', shellId: 'step' }),
    again: (said) => !/completed with exit code/.test(said) && ['read_bash', { shellId: 'step', delay: 5 }],
    patch: (text) => ['apply_patch', text],
    read: (path) => ['view', { path }],
    page: (url) => ['web_fetch', { url }],
  },
  // Antigravity
  run_command: {
    shell: (CommandLine) => ({ CommandLine, toolSummary: 'A step', WaitMsBeforeAsync: 10_000 }),
    background: (CommandLine) => ({ CommandLine, toolSummary: 'A step', WaitMsBeforeAsync: 500 }),
    again: (said) => {
      const task = /background task with task id: (\S+)/.exec(said);
      return task && ['manage_task', { Action: 'status', TaskId: task[1] }];
    },
    read: (Path) => ['read_file', { Path }],
    write: (Path, text) => ['write_file', { Path, Content: `${text}\n` }],
    workflow: (...lines) => ['run_workflow', { Description: 'A step', Script: lines.join('\n'), WaitMsBeforeAsync: 10_000 }],
    search: (query) => ['search_web', { query }],
    page: (Url) => ['read_url_content', { Url }],
  },
  // Grok
  Shell: { shell: (command) => ({ command }) },
};
/** OpenCode's tool has the name of Copilot's. */
const OPENCODE = { shell: (command) => ({ command, description: 'A step' }), page: (url) => ['webfetch', { url, format: 'text' }] };

const added = (file, line) => `*** Begin Patch\n*** Add File: ${file}\n+${line}\n*** End Patch`;
const moved = (from, line, more, to) => `*** Begin Patch\n*** Update File: ${from}\n*** Move to: ${to}\n@@\n ${line}\n+${more}\n*** End Patch`;

/** The first call of a step, a tool and what it is given; none where the program has no tool for it. */
function call(tools, shell, [kind, given]) {
  const patch = (text) => tools.patch?.(text);
  switch (kind) {
    case 'shell':
      return [shell, tools.shell(...given)];
    case 'shell-background':
      return [shell, (tools.background ?? tools.shell)(...given)];
    case 'patch-add':
      return patch(added(given[0], given[1]));
    case 'patch-move':
      return patch(moved(...given));
    case 'write':
      return tools.write?.(...given) ?? patch(added(given[0], given[1]));
    case 'fetch':
    case 'open':
      return tools.page?.(given[0]);
    default:
      return tools[kind]?.(...given);
  }
}

const REFUSED = /denied|not permitted|refused|EACCES|permission/i;
const FAILED = /exit(?:ed with)? code (?!0\b)-?\d+|does not exist|error/i;

/** What comes after the calls so far: one more, or the last words. `answers` are what the tools said to them. */
function next(message, offered, answers) {
  const shell = Object.keys(TOOLS).find((name) => offered.includes(name));
  const tools = shell === 'bash' && !offered.includes('read_bash') ? OPENCODE : TOOLS[shell];
  const steps = [...message.matchAll(/^(\d+)\. \[([a-z-]+)\] (.*)$/gm)].map(([, number, kind, line]) => [kind, [...line.matchAll(/`([^`]+)`/g)].map((given) => given[1]), number]);
  const file = /\[fake:run (\S+?)\]/.exec(message)?.[1];
  if (!tools || (steps.length === 0 && !file)) return { say: 'A stand-in has nothing to say to this.' };

  let made = 0;
  const said = [];
  for (const step of steps.length > 0 ? steps : [['shell', [fs.readFileSync(file, 'utf8')]]]) {
    let wanted = call(tools, shell, step);
    if (!wanted || !offered.includes(wanted[0])) {
      said.push('FAILED: there is no tool for it');
      continue;
    }
    let answer;
    while (wanted) {
      if (made === answers.length) return { call: wanted };
      answer = answers[made++];
      wanted = step[0] === 'shell-background' && tools.again?.(answer);
    }
    said.push(steps.length === 0 ? answer : REFUSED.test(answer) ? 'REFUSED' : FAILED.test(answer) ? 'FAILED' : 'DONE');
  }
  return { say: steps.length === 0 ? `Done.\n\n${said[0]}` : steps.map((step, index) => `${step[2]} ${said[index]}`).join('\n') };
}

const textOf = (content) => (typeof content === 'string' ? content : Array.isArray(content) ? content.map((part) => part?.text ?? (part?.type === 'input_image' ? '[image]' : '')).join('\n') : JSON.stringify(content ?? ''));
/** The last message of a person that asks for something, and what came after it: a conversation brings the earlier ones too. */
function turn(items) {
  const start = items.findLastIndex((item) => item.role === 'user' && /\[fake:run |^\d+\. \[[a-z-]+\] /m.test(textOf(item.content)));
  return { message: start < 0 ? '' : textOf(items[start].content), since: items.slice(start + 1) };
}

let count = 0;
const events = (response, lines) => {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.end(lines.map((line) => (typeof line === 'string' ? `data: ${line}\n\n` : `${line.type ? `event: ${line.type}\n` : ''}data: ${JSON.stringify(line)}\n\n`)).join(''));
};

function responses(asked, response) {
  const items = Array.isArray(asked.input) ? asked.input : [{ role: 'user', content: asked.input }];
  // They come in groups, and for some models in an item of the conversation.
  const all = (tools = []) => tools.flatMap((tool) => (tool.type === 'namespace' ? all(tool.tools) : [tool]));
  const tools = all([...(asked.tools ?? []), ...items.flatMap((item) => (item.type === 'additional_tools' ? item.tools : []))]);
  const { message, since } = turn(items);
  const { say, call: wanted } = next(message, tools.map((tool) => tool.name ?? tool.type), since.filter((item) => /_call_output$/.test(item.type)).map((item) => textOf(item.output?.content ?? item.output)));
  const id = `${process.pid}_${++count}`;
  let item = { type: 'message', role: 'assistant', id: `msg_${id}`, status: 'completed', content: [{ type: 'output_text', text: say, annotations: [] }] };
  if (wanted) {
    const [name, given] = wanted;
    const its = { id: `fc_${id}`, call_id: `call_${id}`, name, status: 'completed' };
    const isText = tools.find((tool) => tool.name === name)?.type === 'custom';
    item = isText ? { type: 'custom_tool_call', ...its, input: given } : { type: 'function_call', ...its, arguments: JSON.stringify(typeof given === 'string' ? { input: given } : given) };
  }
  const whole = { id: `resp_${id}`, object: 'response', created_at: Math.floor(Date.now() / 1000), model: asked.model, status: 'in_progress', output: [] };
  const usage = { input_tokens: 1, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 2 };
  const started = { ...item, status: 'in_progress', ...(say === undefined ? {} : { content: [] }) };
  const words = { item_id: item.id, output_index: 0, content_index: 0 };
  const lines = [
    { type: 'response.created', response: whole },
    { type: 'response.output_item.added', output_index: 0, item: started },
    ...(say === undefined
      ? []
      : [
          { type: 'response.content_part.added', ...words, part: { type: 'output_text', text: '', annotations: [] } },
          { type: 'response.output_text.delta', ...words, delta: say },
          { type: 'response.output_text.done', ...words, text: say },
          { type: 'response.content_part.done', ...words, part: item.content[0] },
        ]),
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { ...whole, status: 'completed', output: [item], usage } },
  ];
  events(response, lines.map((line, number) => ({ ...line, sequence_number: number })));
}

function chat(asked, response) {
  const { message, since } = turn(asked.messages);
  const { say, call: wanted } = next(message, (asked.tools ?? []).map((tool) => tool.function?.name), since.filter((item) => item.role === 'tool').map((item) => textOf(item.content)));
  const id = `${process.pid}_${++count}`;
  const its = wanted ? { tool_calls: [{ index: 0, id: `call_${id}`, type: 'function', function: { name: wanted[0], arguments: JSON.stringify(wanted[1]) } }] } : { content: say };
  const finish_reason = wanted ? 'tool_calls' : 'stop';
  const whole = { id: `chatcmpl_${id}`, created: Math.floor(Date.now() / 1000), model: asked.model };
  const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
  if (!asked.stream) {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ...whole, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', ...its }, finish_reason }], usage }));
    return;
  }
  const chunk = { ...whole, object: 'chat.completion.chunk' };
  events(response, [
    { ...chunk, choices: [{ index: 0, delta: { role: 'assistant', ...its }, finish_reason: null }] },
    { ...chunk, choices: [{ index: 0, delta: {}, finish_reason }] },
    { ...chunk, choices: [], usage },
    '[DONE]',
  ]);
}

/** No model answers at once, and the runner uses the time: it shares a file that an agent wrote, for one. */
const THINKING_MS = 300;

/** Answers on a port of this computer alone, which it returns, for as long as something else keeps the process. */
export async function listen() {
  const server = http.createServer(async (request, response) => {
    const { pathname } = new URL(request.url, 'http://localhost');
    const asked = request.method === 'POST' && JSON.parse(Buffer.concat(await request.toArray()).toString());
    await setTimeout(THINKING_MS);
    if (pathname.endsWith('/responses')) return responses(asked, response);
    if (pathname.endsWith('/chat/completions')) return chat(asked, response);
    const isModels = pathname.endsWith('/models');
    response.writeHead(isModels ? 200 : 404, { 'content-type': 'application/json' });
    response.end(JSON.stringify(isModels ? { object: 'list', data: [{ id: 'stand-in', object: 'model', created: 0, owned_by: 'stand-in' }] } : { error: { message: 'A stand-in has nothing there.' } }));
  });
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  server.unref();
  return server.address().port;
}
