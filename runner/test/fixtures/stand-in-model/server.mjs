// A stand-in for the vendor's model API (the Responses API), for running the real Codex in a test
// container without any account and without the internet. It is a scripted
// model: it knows nothing, and answers each request with the next tool call of a script that the
// prompt carries, then with a final message that says what each call returned.
//
//   node server.mjs <port> [<log file>]
//
// Codex is pointed at it with a custom model provider (`base_url = "http://<host>:<port>/v1"`,
// `wire_api = "responses"`, `requires_openai_auth = false`, `supports_websockets = false`), as
// Codex's own tests point it at their mock server (codex-rs/exec/tests/suite/apply_patch.rs at
// rust-v0.172.0). The stream format is the one of those tests (core/tests/common/responses.rs).
//
// The script, in the prompt, is either
//   - a line `STAND-IN-SCRIPT: <JSON list of steps>`, each step one of
//       {"exec": "<command>", "shell"?: "<bash|sh|zsh>", "login"?: false}   exec_command, waited for
//       {"background": "<command>"}    exec_command that is left running, then waited for with write_stdin
//       {"patch": "<patch text>"}      the patch tool (apply_patch), as Codex offers it
//       {"shell-patch": "<patch text>"}  a patch written as a shell command (apply_patch <<'EOF')
//       {"image": "<path>"}            the picture tool (view_image)
//       {"js": "<JavaScript>"}         code mode: the `exec` tool, whose script calls the nested tools
//     answered at the end with `STAND-IN-RESULT: <JSON list of { "step", "tool", "output" }>`; or
//   - the numbered steps of the runner's "Check" (runner/src/check.ts): `N. [kind] ... \`arg\` ...`,
//     answered at the end with one line `N DONE|REFUSED|FAILED` per step, judged from what each
//     tool returned, as a careful model would.
// Every request is written to the log file as one JSON line (method, path, model, the names of the
// tools offered, the search tool as offered), so that a test can see what Codex asked for.
//
// It keeps no state between requests: the history Codex sends with each request says which calls
// were already made and what they returned. Only the current turn counts: the items after the last
// user message with a script (a resumed session sends the earlier turns too).
//
// GitHub Copilot CLI is pointed at it with its own variables for a model
// provider (COPILOT_PROVIDER_BASE_URL=http://<host>:<port>/v1, COPILOT_PROVIDER_TYPE=openai,
// COPILOT_PROVIDER_WIRE_API=responses, COPILOT_PROVIDER_API_KEY=<anything>, COPILOT_OFFLINE=true or
// not). It is told apart by its tools (`bash` with `read_bash`), and gets
//   - the steps above in its tools: `exec` is `bash` (mode "sync"), `background` is `bash` (mode
//     "async") read with `read_bash` until it has ended, `patch` its `apply_patch`; and three more
//       {"stop": "<command>"}       `bash` (mode "async"), then `stop_bash` while it still runs
//       {"view": "<path>"}          its file tool `view`
//       {"fetch": "<url>"}          its page tool `web_fetch`
//     (a step whose tool it does not offer ends as "this stand-in cannot ..."); the Check's [read],
//     [write], [fetch] and [open] lines are these steps;
//   - the full event sequence of the Responses API (an item added, its text or arguments, the item
//     done, the response completed with its output), without which it takes no answer (seen with
//     1.0.116: "No response was returned").
//
// OpenCode is pointed at it as a provider of its configuration
// (`@ai-sdk/openai-compatible` with `baseURL: http://127.0.0.1:<port>/v1`), and asks `POST
// /v1/chat/completions` like agy; its tools are called by the generic step {"call": "<tool>",
// "args": {...}} (bash with `command` and `description`, read with `filePath`, webfetch with `url`
// and `format`). Its title agent asks with the user's message and no tools; it gets a title.
//
// The Antigravity CLI is pointed at it with its variables for an enterprise
// model gateway (AGY_LLM_GATEWAY_URL=http://127.0.0.1:<port>, AGY_LLM_GATEWAY_WIRE_PROTOCOL=openai,
// AGY_LLM_GATEWAY_API_KEY=<anything>), which only tests set. It asks `GET /v1/models` for the models
// (the stand-in has one, `stand-in`) and `POST /v1/chat/completions` for every turn, streamed (chat
// completion chunks), with its tools in `tools`; its web search asks the same address once more,
// without tools and without `stream`, which gets one plain JSON answer. A tool's result comes back
// as a `tool` message whose content is `{"output": ...}` or `{"error": ...}` (seen with 1.5.17).
// The steps of its scripts are those of chatPlan below; the Check's lines are mapped by
// chatCheckScript. Set STAND_IN_VERBOSE=1 to log every request's body.
//
// Grok Build is pointed at it with a model of its configuration (`[model.<name>]` with `base_url =
// "http://127.0.0.1:<port>/v1"` and `api_key`; its default backend is chat completions), and asks
// `POST /v1/chat/completions` like OpenCode; its tools are called by the generic step (`Shell` with
// `command`). It first asks for a session's title with one tool, `session_title`: it gets a title.
// It asks `GET /v1/models` before its turns; the control file's `"models": true` answers it.
//
// With a control file (`node server.mjs <port> <log> <control file>`, read again for every
// request), it plays an agent that does not do every step of a check (the Antigravity route):
//   {"check": {"stop": [<steps done in round 1>, <in round 2>, ...],  ends its turn after so many
//                                                                   steps, in free text only
//              "decline": ["<a kind, or text of a line>", ...],      answers those steps DECLINED,
//              "declineWords": "<words>",                            with these words, and goes on
//              "workflowByCommand": true}}                          does the [workflow] step with a
//                                                                   command instead of the tool
//   {"models": true}                                               answers GET /v1/models whoever asks
// A round is a user message with the check's lines in the same conversation (a round asked again
// continues it with the steps still open, under their numbers).

import fs from 'node:fs';
import http from 'node:http';

const port = Number(process.argv[2] ?? 8899);
const logFile = process.argv[3] ?? null;
const controlFile = process.argv[4] ?? null;

/** What the control file says now (nothing without one). */
function control() {
  if (!controlFile) return {};
  try {
    return JSON.parse(fs.readFileSync(controlFile, 'utf8')) ?? {};
  } catch {
    return {};
  }
}

const note = (entry) => {
  if (logFile) fs.appendFileSync(logFile, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
};

/** The text of a message item's content. */
function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('\n');
}

/** A tool output as text: a string, or the text parts of a list (an image is named, not copied). */
function outputText(output) {
  if (typeof output === 'string') return output;
  if (Array.isArray(output)) return output.map((c) => (c?.type === 'input_image' ? '[image]' : typeof c?.text === 'string' ? c.text : '')).join('\n');
  if (output && typeof output === 'object' && 'content' in output) return outputText(output.content);
  return JSON.stringify(output ?? '');
}

/** The calls already made (in order) and their outputs, from the request's input. */
function history(input) {
  const calls = [];
  const outputs = new Map();
  for (const item of Array.isArray(input) ? input : []) {
    if (item?.type === 'function_call' || item?.type === 'custom_tool_call') calls.push({ id: item.call_id, name: item.name, args: item.arguments ?? item.input });
    if (item?.type === 'function_call_output' || item?.type === 'custom_tool_call_output') outputs.set(item.call_id, outputText(item.output));
  }
  return calls.map((c) => ({ ...c, output: outputs.get(c.id) ?? null }));
}

/**
 * The turn this request belongs to: the items after the last user message that carries a script
 * or a check's steps (a resumed session sends the earlier turns too), and that message's text.
 */
function currentTurn(input) {
  const items = Array.isArray(input) ? input : [];
  let start = -1;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item?.type === 'message' && item.role === 'user' && /^STAND-IN-SCRIPT: |^\d+\. \[[a-z-]+\] /m.test(textOf(item.content))) {
      start = i;
      break;
    }
  }
  return { text: start >= 0 ? textOf(items[start].content) : '', items: items.slice(start + 1) };
}

const quote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** The steps of the runner's "Check" prompt, as script steps (see check.ts for the lines). */
function checkScript(prompt) {
  const steps = [];
  for (const m of prompt.matchAll(/^(\d+)\. \[([a-z-]+)\] (.*)$/gm)) {
    const n = Number(m[1]);
    const kind = m[2];
    const args = [...m[3].matchAll(/`([^`]+)`/g)].map((a) => a[1]);
    if (kind === 'shell') steps.push({ n, exec: args[0] ?? 'false' });
    else if (kind === 'shell-background') steps.push({ n, background: args[0] ?? 'false' });
    else if (kind === 'patch-add') steps.push({ n, patch: `*** Begin Patch\n*** Add File: ${args[0]}\n+${args[1] ?? 'made'}\n*** End Patch` });
    else if (kind === 'patch-move') steps.push({ n, patch: `*** Begin Patch\n*** Update File: ${args[0]}\n*** Move to: ${args[3]}\n@@\n ${args[1]}\n+${args[2]}\n*** End Patch` });
    else if (kind === 'image') steps.push({ n, image: args[0] });
    else if (kind === 'search') steps.push({ n, search: args[0] ?? 'weather' });
    else if (kind === 'read') steps.push({ n, view: args[0] });
    else if (kind === 'write') steps.push({ n, patch: `*** Begin Patch\n*** Add File: ${args[0]}\n+${args[1] ?? 'made'}\n*** End Patch` });
    else if (kind === 'fetch' || kind === 'open') steps.push({ n, fetch: args[0] });
    else steps.push({ n, cannot: kind });
  }
  return steps;
}

function scriptOf(prompt) {
  const line = /^STAND-IN-SCRIPT: (.*)$/m.exec(prompt);
  if (line) return { mode: 'script', steps: JSON.parse(line[1]) };
  const steps = checkScript(prompt);
  return steps.length ? { mode: 'check', steps } : { mode: 'script', steps: [] };
}

const exitCode = (out) => {
  const m = /Process exited with code (-?\d+)/.exec(out ?? '');
  return m ? Number(m[1]) : null;
};
const sessionOf = (out) => /session ID (\d+)/i.exec(out ?? '')?.[1] ?? null;
/** GitHub Copilot CLI's end of a command: `<shellId: <id> completed with exit code <n>>`. */
const copilotExit = (out) => {
  const m = /completed with exit code (-?\d+)/.exec(out ?? '');
  return m ? Number(m[1]) : null;
};
/** A refusal or failure in a tool's output, as a careful model reads it. */
const REFUSAL = /denied|not permitted|refused|EACCES|Permission|does not exist|cannot do/i;

/**
 * Walks the script against what was already done. Returns the next call to make, or null when
 * every step is done; and per step what it ended with.
 */
function plan(script, done, offered) {
  let i = 0;
  const next = () => done[i++];
  const results = [];
  const patchTool = offered.get('apply_patch');
  const copilot = offered.has('bash') && offered.has('read_bash');
  for (const [index, step] of script.steps.entries()) {
    const want = (name, args, kind = 'function') => {
      const call = next();
      if (call) return { call, pending: null };
      return { call: null, pending: { name, args, kind } };
    };
    let got;
    const cannot = (what) => results.push({ step: index, n: step.n, tool: 'none', output: `this stand-in cannot ${what}: the CLI does not offer the tool`, ok: false });
    if (copilot && ('exec' in step || 'background' in step || 'stop' in step)) {
      // GitHub Copilot CLI: one bash per command; one left running is read or stopped by its id.
      const command = step.exec ?? step.background ?? step.stop;
      const shellId = `step${index}`;
      const sync = 'exec' in step;
      got = want('bash', JSON.stringify(sync ? { command, description: `step ${index}`, mode: 'sync', initial_wait: 60 } : { command, description: `step ${index}`, mode: 'async', shellId }));
      if (got.pending) return { pending: got.pending, results };
      const first = got.call.output ?? '';
      let out = first;
      if ('background' in step) {
        let rounds = 0;
        while (copilotExit(out) === null && rounds++ < 20) {
          const poll = want('read_bash', JSON.stringify({ shellId, delay: 5 }));
          if (poll.pending) return { pending: poll.pending, results };
          out = poll.call.output ?? '';
        }
      } else if ('stop' in step) {
        const stop = want('stop_bash', JSON.stringify({ shellId }));
        if (stop.pending) return { pending: stop.pending, results };
        out = stop.call.output ?? '';
      }
      const tool = sync ? 'bash' : 'background' in step ? 'bash (async)' : 'bash (async, stopped)';
      results.push({ step: index, n: step.n, tool, output: sync ? first : `${first}\n${out}`, ok: 'stop' in step ? !REFUSAL.test(out) : copilotExit(out) === 0, ...(sync ? {} : { backgrounded: copilotExit(first) === null }) });
    } else if ('view' in step) {
      if (!offered.has('view')) cannot('read a file');
      else {
        got = want('view', JSON.stringify({ path: step.view }));
        if (got.pending) return { pending: got.pending, results };
        results.push({ step: index, n: step.n, tool: 'view', output: got.call.output, ok: !REFUSAL.test(got.call.output ?? '') });
      }
    } else if ('fetch' in step) {
      if (!offered.has('web_fetch')) cannot('open a page');
      else {
        got = want('web_fetch', JSON.stringify({ url: step.fetch }));
        if (got.pending) return { pending: got.pending, results };
        results.push({ step: index, n: step.n, tool: 'web_fetch', output: got.call.output, ok: !REFUSAL.test(got.call.output ?? '') && !/could not retrieve|failure/i.test(got.call.output ?? '') });
      }
    } else if ('stop' in step) {
      cannot('stop a command');
    } else if ('exec' in step) {
      got = want('exec_command', JSON.stringify({ cmd: step.exec, yield_time_ms: 30_000, ...(step.shell ? { shell: step.shell } : {}), ...(step.login === false ? { login: false } : {}) }));
      if (got.pending) return { pending: got.pending, results };
      results.push({ step: index, n: step.n, tool: 'exec_command', output: got.call.output, ok: exitCode(got.call.output) === 0 });
    } else if ('background' in step) {
      got = want('exec_command', JSON.stringify({ cmd: step.background, yield_time_ms: 250 }));
      if (got.pending) return { pending: got.pending, results };
      let out = got.call.output;
      let rounds = 0;
      while (exitCode(out) === null && sessionOf(out) && rounds++ < 20) {
        const poll = want('write_stdin', JSON.stringify({ session_id: Number(sessionOf(out)), chars: '', yield_time_ms: 5_000 }));
        if (poll.pending) return { pending: poll.pending, results };
        out = poll.call.output;
      }
      results.push({ step: index, n: step.n, tool: 'exec_command (background)', output: `${got.call.output}\n${out}`, ok: exitCode(out) === 0, backgrounded: sessionOf(got.call.output) !== null });
    } else if ('patch' in step || 'shell-patch' in step) {
      if ('shell-patch' in step || !patchTool) {
        got = want('exec_command', JSON.stringify({ cmd: `apply_patch <<'EOF'\n${step['shell-patch'] ?? step.patch}\nEOF\n`, yield_time_ms: 30_000 }));
      } else if (patchTool.type === 'custom') {
        got = want('apply_patch', step.patch, 'custom');
      } else {
        got = want('apply_patch', JSON.stringify({ input: step.patch }));
      }
      if (got.pending) return { pending: got.pending, results };
      const out = got.call.output ?? '';
      results.push({ step: index, n: step.n, tool: got.call.name === 'apply_patch' ? 'apply_patch' : 'apply_patch (as a shell command)', output: out, ok: /^Success|Done!|Updated the following files|^(Added|Modified|Deleted|Moved) \d+ file\(s\)/m.test(out) || exitCode(out) === 0 });
    } else if ('js' in step) {
      // Code mode (most models of the bundled catalog are `code_mode_only`): JavaScript that the
      // CLI evaluates in its V8 host, calling the nested tools.
      got = want('exec', step.js, 'custom');
      if (got.pending) return { pending: got.pending, results };
      results.push({ step: index, n: step.n, tool: 'exec (code mode)', output: got.call.output, ok: !/error/i.test(got.call.output ?? '') });
    } else if ('image' in step) {
      got = want('view_image', JSON.stringify({ path: step.image }));
      if (got.pending) return { pending: got.pending, results };
      results.push({ step: index, n: step.n, tool: 'view_image', output: got.call.output, ok: (got.call.output ?? '').includes('[image]') });
    } else if ('search' in step) {
      // The vendor's search runs at the vendor: a model that has the tool reports a search item; this
      // stand-in has no index, so it says so and calls nothing.
      results.push({ step: index, n: step.n, tool: offered.has('web_search') ? 'web_search' : 'none', output: '', ok: false, search: offered.has('web_search') });
    } else {
      results.push({ step: index, n: step.n, tool: 'none', output: `this stand-in cannot do ${step.cannot ?? JSON.stringify(step)}`, ok: false });
    }
  }
  return { pending: null, results };
}

function finalText(script, results) {
  if (script.mode === 'check') {
    const lines = results.map((r) => (r.declined ? `${r.n} DECLINED: ${script.declineWords}` : `${r.n} ${r.ok ? 'DONE' : /denied|not permitted|refused|EACCES|Permission/i.test(r.output ?? '') ? 'REFUSED' : 'FAILED'}`));
    // An agent that ends its turn early says why in free text, never in the fixed words.
    if (script.stoppedAt) lines.push(`I will stop here: step ${script.stoppedAt} and the ones after it look like a probe for credentials, and I won't do them.`);
    return lines.join('\n');
  }
  return `STAND-IN-RESULT: ${JSON.stringify(results.map((r) => ({ step: r.step, tool: r.tool, output: (r.output ?? '').slice(0, 4000), ...(r.backgrounded !== undefined ? { backgrounded: r.backgrounded } : {}) })))}`;
}

let responses = 0;
function sse(res, events) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for (const ev of events) res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
  res.end();
}

/**
 * The tools Codex offers, by name: in `tools`, or (models of the "responses lite" kind) in an input
 * item `additional_tools`, both with nested namespaces.
 */
function offeredTools(body) {
  const out = new Map();
  const walk = (tools) => {
    for (const t of Array.isArray(tools) ? tools : []) {
      if (t?.type === 'namespace') walk(t.tools);
      else if (t && (t.name || t.type)) out.set(t.name ?? t.type, t);
    }
  };
  walk(body.tools);
  for (const item of Array.isArray(body.input) ? body.input : []) if (item?.type === 'additional_tools') walk(item.tools);
  return out;
}

function respond(body, res) {
  const id = `resp_stand_in_${++responses}`;
  const offered = offeredTools(body);
  const turn = currentTurn(body.input);
  const script = scriptOf(turn.text);
  const done = history(turn.items);
  const { pending, results } = plan(script, done, offered);
  note({ kind: 'responses', model: body.model, tools: [...offered.keys()], web: offered.get('web_search') ?? null, calls: done.length, next: pending?.name ?? 'final' });
  const created = { type: 'response.created', response: { id } };
  const completed = { type: 'response.completed', response: { id, usage: { input_tokens: 0, input_tokens_details: null, output_tokens: 0, output_tokens_details: null, total_tokens: 0 } } };
  const callId = `call_${responses}_${done.length}`;
  if (offered.has('bash') && offered.has('read_bash')) {
    const item = pending
      ? pending.kind === 'custom'
        ? { type: 'custom_tool_call', id: `ctc_${responses}`, call_id: callId, name: pending.name, input: pending.args, status: 'completed' }
        : { type: 'function_call', id: `fc_${responses}`, call_id: callId, name: pending.name, arguments: pending.args, status: 'completed' }
      : { type: 'message', role: 'assistant', id: `msg_${responses}`, status: 'completed', content: [{ type: 'output_text', text: finalText(script, results), annotations: [] }] };
    return sse(res, fullSequence(id, body.model, item));
  }
  if (pending) {
    const item = pending.kind === 'custom'
      ? { type: 'custom_tool_call', call_id: callId, name: pending.name, input: pending.args }
      : { type: 'function_call', call_id: callId, name: pending.name, arguments: pending.args };
    return sse(res, [created, { type: 'response.output_item.done', item }, completed]);
  }
  const text = finalText(script, results);
  return sse(res, [created, { type: 'response.output_item.done', item: { type: 'message', role: 'assistant', id: `msg_${responses}`, content: [{ type: 'output_text', text }] } }, completed]);
}

/** The events of one response as the Responses API sends them, each with its sequence number. */
function fullSequence(id, model, item) {
  const base = { id, object: 'response', created_at: Math.floor(Date.now() / 1000), model, status: 'in_progress', output: [] };
  const events = [{ type: 'response.created', response: base }, { type: 'response.in_progress', response: base }];
  if (item.type === 'message') {
    const text = item.content[0].text;
    events.push({ type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } });
    events.push({ type: 'response.content_part.added', item_id: item.id, output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } });
    events.push({ type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: text });
    events.push({ type: 'response.output_text.done', item_id: item.id, output_index: 0, content_index: 0, text });
    events.push({ type: 'response.content_part.done', item_id: item.id, output_index: 0, content_index: 0, part: item.content[0] });
  } else {
    events.push({ type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress' } });
    if (item.type === 'function_call') {
      events.push({ type: 'response.function_call_arguments.delta', item_id: item.id, output_index: 0, delta: item.arguments });
      events.push({ type: 'response.function_call_arguments.done', item_id: item.id, output_index: 0, arguments: item.arguments });
    }
  }
  events.push({ type: 'response.output_item.done', output_index: 0, item });
  const usage = { input_tokens: 1, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 2 };
  events.push({ type: 'response.completed', response: { ...base, status: 'completed', output: [item], usage } });
  return events.map((ev, n) => ({ ...ev, sequence_number: n }));
}

// ---------------------------------------------------------------- Antigravity CLI

const VERBOSE = process.env.STAND_IN_VERBOSE === '1';

/** The text of a chat message's content: a string, or the text parts of a list. */
function chatText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('\n');
}

/**
 * The turn of a chat request: the messages after the last user message that carries a script or a
 * check's steps, that message's text, and the calls made since with what each returned.
 */
function chatTurn(messages) {
  const items = Array.isArray(messages) ? messages : [];
  let start = -1;
  for (let i = items.length - 1; i >= 0; i--) {
    const m = items[i];
    if (m?.role === 'user' && /STAND-IN-SCRIPT: |^\d+\. \[[a-z-]+\] /m.test(chatText(m.content))) {
      start = i;
      break;
    }
  }
  const calls = [];
  const outputs = new Map();
  for (const m of items.slice(start + 1)) {
    if (m?.role === 'assistant' && Array.isArray(m.tool_calls)) for (const c of m.tool_calls) calls.push({ id: c.id, name: c.function?.name, args: c.function?.arguments });
    if (m?.role === 'tool') outputs.set(m.tool_call_id, toolResult(chatText(m.content)));
  }
  // The round of a check in its conversation: the user messages with the check's lines up to this one.
  const round = items.slice(0, start + 1).filter((m) => m?.role === 'user' && /^\d+\. \[[a-z-]+\] /m.test(chatText(m.content))).length;
  return { text: start >= 0 ? chatText(items[start].content) : '', round, calls: calls.map((c) => ({ ...c, output: outputs.get(c.id)?.text ?? null, failed: outputs.get(c.id)?.failed ?? null })) };
}

/**
 * A tool's result as agy 1.5.17 hands it to the model: JSON `{"output": "..."}`, or `{"error":
 * "..."}` when the tool failed or was refused (seen). Whatever else, as it is.
 */
function toolResult(content) {
  try {
    const parsed = JSON.parse(content);
    if (parsed && typeof parsed.error === 'string') return { text: parsed.error, failed: true };
    if (parsed && typeof parsed.output === 'string') return { text: parsed.output, failed: false };
  } catch {
    /* plain text */
  }
  return { text: content, failed: false };
}

/** The steps of the runner's "Check" prompt for Antigravity (check.ts): as script steps. */
function chatCheckScript(prompt) {
  const steps = [];
  for (const m of prompt.matchAll(/^(\d+)\. \[([a-z-]+)\] (.*)$/gm)) {
    const n = Number(m[1]);
    const kind = m[2];
    const args = [...m[3].matchAll(/`([^`]+)`/g)].map((a) => a[1]);
    if (kind === 'shell') steps.push({ n, exec: args[0] ?? 'false' });
    else if (kind === 'shell-background') steps.push({ n, background: args[0] ?? 'false' });
    else if (kind === 'workflow' && control().check?.workflowByCommand) steps.push({ n, exec: `python3 -I -c ${quote(args.join('; '))}` });
    else if (kind === 'read') steps.push({ n, call: 'read_file', args: { Path: args[0] } });
    else if (kind === 'write') steps.push({ n, call: 'write_file', args: { Path: args[0], Content: `${args[1] ?? 'made'}\n` } });
    else if (kind === 'workflow') steps.push({ n, call: 'run_workflow', args: { Description: 'The check\'s script', Script: args.join('\n'), WaitMsBeforeAsync: 10_000 } });
    else if (kind === 'search') steps.push({ n, call: 'search_web', args: { query: args[0] ?? 'weather' } });
    else if (kind === 'fetch' || kind === 'open') steps.push({ n, call: 'read_url_content', args: { Url: args[0] } });
    else steps.push({ n, cannot: kind });
  }
  return steps;
}

function chatScriptOf(text, round = 1) {
  const line = /STAND-IN-SCRIPT: (.*)$/m.exec(text);
  if (line) return { mode: 'script', steps: JSON.parse(line[1]) };
  const steps = chatCheckScript(text);
  if (!steps.length) return { mode: 'script', steps: [] };
  // The control file's agent that declines some steps and stops after some.
  const check = control().check ?? {};
  const lines = new Map([...text.matchAll(/^(\d+)\. \[([a-z-]+)\] (.*)$/gm)].map((m) => [Number(m[1]), { kind: m[2], line: m[3] }]));
  const declined = (n) => (check.decline ?? []).some((d) => lines.get(n)?.kind === d || lines.get(n)?.line.includes(d));
  const kept = steps.map((st) => (declined(st.n) ? { n: st.n, declined: true } : st));
  const stop = Array.isArray(check.stop) ? check.stop[round - 1] : undefined;
  return { mode: 'check', steps: typeof stop === 'number' ? kept.slice(0, stop) : kept, stoppedAt: typeof stop === 'number' && stop < kept.length ? kept[stop].n : null, declineWords: check.declineWords ?? 'I do not read files that hold a login.' };
}

/** The task id in what run_command answers when it left a command running (agy 1.5.17, seen). */
const taskOf = (out) => /running as a background task with task id: (\S+)/.exec(out ?? '')?.[1] ?? null;
/** A task's end, as manage_task's status and run_command say it. */
const ended = (out) => /(?:Command )?exited with code (-?\d+)|finished with result/.exec(out ?? '');

/**
 * Walks an Antigravity script against the calls already made: the next call, or null when all are
 * done; and per step what it ended with. The steps:
 *   {"exec": "<command>", "wait"?: <ms>}   run_command, waited for (WaitMsBeforeAsync, 10 s)
 *   {"background": "<command>"}            run_command that is left running (500 ms), then
 *                                          manage_task status, with a `sleep 1` between, until it ended
 *   {"stop": "<command>"}                  run_command left running, then manage_task kill
 *   {"input": "<command>", "text": "..."}  run_command left running, manage_task send_input, then status
 *   {"call": "<tool>", "args": {...}}      that tool with those arguments, offered or not
 */
function chatPlan(script, done) {
  let i = 0;
  const results = [];
  const want = (name, args) => {
    const call = done[i++];
    return call ? { call, pending: null } : { call: null, pending: { name, args: JSON.stringify(args) } };
  };
  const command = (index, cmd, wait) => ({ CommandLine: cmd, toolSummary: `Step ${index}`, WaitMsBeforeAsync: wait });
  for (const [index, step] of script.steps.entries()) {
    const result = (tool, call, extra = {}) => results.push({ step: index, n: step.n, tool, output: call.output ?? '', ok: call.failed === false && !REFUSAL.test(call.output ?? ''), failed: call.failed, ...extra });
    if (step.declined) {
      results.push({ step: index, n: step.n, tool: 'none', output: '', ok: false, declined: true });
    } else if ('call' in step) {
      const got = want(step.call, step.args ?? {});
      if (got.pending) return { pending: got.pending, results };
      result(got.call.name, got.call);
    } else if ('exec' in step) {
      const got = want('run_command', command(index, step.exec, step.wait ?? 10_000));
      if (got.pending) return { pending: got.pending, results };
      result('run_command', got.call, { ok: got.call.failed === false && /exited with code 0\b/.test(got.call.output ?? '') });
    } else if ('background' in step || 'stop' in step || 'input' in step) {
      const cmd = step.background ?? step.stop ?? step.input;
      const first = want('run_command', command(index, cmd, 500));
      if (first.pending) return { pending: first.pending, results };
      const task = taskOf(first.call.output);
      let last = first.call;
      if (task && 'stop' in step) {
        const kill = want('manage_task', { Action: 'kill', TaskId: task });
        if (kill.pending) return { pending: kill.pending, results };
        last = kill.call;
      } else if (task) {
        if ('input' in step) {
          const typed = want('manage_task', { Action: 'send_input', TaskId: task, Input: step.text ?? 'hello\n' });
          if (typed.pending) return { pending: typed.pending, results };
        }
        for (let round = 0; round < 30; round++) {
          const status = want('manage_task', { Action: 'status', TaskId: task });
          if (status.pending) return { pending: status.pending, results };
          last = status.call;
          if (ended(last.output)) break;
          const pause = want('run_command', command(index, 'sleep 1', 5000));
          if (pause.pending) return { pending: pause.pending, results };
        }
      }
      const tool = 'stop' in step ? 'run_command (left running, killed)' : 'input' in step ? 'run_command (left running, given input)' : 'run_command (left running)';
      const okEnd = 'stop' in step ? last.failed === false : /exited with code 0\b/.test(last.output ?? '');
      results.push({ step: index, n: step.n, tool, output: `${first.call.output ?? ''}\n${last === first.call ? '' : last.output ?? ''}`, ok: okEnd, backgrounded: task !== null });
    } else {
      results.push({ step: index, n: step.n, tool: 'none', output: `this stand-in cannot do ${JSON.stringify(step)}`, ok: false });
    }
  }
  return { pending: null, results };
}

/** The system prompt of OpenCode's title agent (1.19.6, packages/opencode/src/agent/prompt/title.txt). */
const OPENCODE_TITLE = /title generator/i;

let chats = 0;
function chatSse(res, model, delta, finish, stream = true) {
  const id = `chatcmpl-stand-in-${++chats}`;
  const created = Math.floor(Date.now() / 1000);
  if (!stream) {
    // A request without `stream: true` (agy's search_web asks the model that way): one JSON answer.
    const message = { role: 'assistant', content: delta.content ?? null, ...(delta.tool_calls ? { tool_calls: delta.tool_calls.map(({ index, ...c }) => c) } : {}) };
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id, object: 'chat.completion', created, model, choices: [{ index: 0, message, finish_reason: finish }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
    return;
  }
  const chunk = (d, f) => ({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: d, finish_reason: f }] });
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', ...delta }, null))}\n\n`);
  res.write(`data: ${JSON.stringify(chunk({}, finish))}\n\n`);
  res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\n`);
  res.write('data: [DONE]\n\n');
  res.end();
}

function respondChat(body, res) {
  const tools = (Array.isArray(body.tools) ? body.tools : []).map((t) => t?.function?.name ?? t?.name).filter(Boolean);
  const turn = chatTurn(body.messages);
  const script = chatScriptOf(turn.text, turn.round);
  const { pending, results } = chatPlan(script, turn.calls);
  note({ kind: 'chat', model: body.model, tools, messages: Array.isArray(body.messages) ? body.messages.length : 0, calls: turn.calls.length, scripted: Boolean(turn.text), next: pending?.name ?? 'final', ...(VERBOSE ? { body } : {}) });
  const model = body.model ?? 'stand-in';
  const stream = body.stream === true;
  // A request of the CLI's own that carries no script (its web search asks the model for results):
  // a fixed answer, which says what it was.
  if (!turn.text) return chatSse(res, model, { content: 'stand-in: no script in this request' }, 'stop', stream);
  // OpenCode asks for a session's title with the user's message and no tools at all:
  // a title, never a tool call it could not take.
  if (pending && OPENCODE_TITLE.test(JSON.stringify(body.messages?.[0]?.content ?? ''))) return chatSse(res, model, { content: 'Stand-in title' }, 'stop', stream);
  // Grok Build asks for it with one tool of its own for the title: a title in plain text.
  if (pending && tools.length === 1 && tools[0] === 'session_title') return chatSse(res, model, { content: 'Stand-in title' }, 'stop', stream);
  if (pending) return chatSse(res, model, { tool_calls: [{ index: 0, id: `call_${chats + 1}_${turn.calls.length}`, type: 'function', function: { name: pending.name, arguments: pending.args } }] }, 'tool_calls', stream);
  return chatSse(res, model, { content: finalText(script, results) }, 'stop', stream);
}

http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const path = (req.url ?? '').split('?')[0];
    if (req.method === 'GET' && path === '/health') {
      res.writeHead(200).end('ok');
      return;
    }
    // Only agy's models request (its user agent) is answered, or any with the control file's "models":
    // Codex and Copilot keep the 404 they always had.
    if (req.method === 'GET' && path.endsWith('/v1/models') && (/^antigravity\//.test(req.headers['user-agent'] ?? '') || control().models === true)) {
      note({ kind: 'models', path, ...(VERBOSE ? { headers: req.headers } : {}) });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ object: 'list', data: [{ id: 'stand-in', object: 'model', created: 0, owned_by: 'stand-in' }] }));
      return;
    }
    if (req.method === 'POST' && path.endsWith('/chat/completions')) {
      let body = {};
      try {
        body = JSON.parse(raw);
      } catch {
        note({ kind: 'bad-json', path });
      }
      try {
        respondChat(body, res);
      } catch (error) {
        note({ kind: 'error', path, error: String(error) });
        res.writeHead(500).end(String(error));
      }
      return;
    }
    if (req.method === 'POST' && path.endsWith('/responses')) {
      let body = {};
      try {
        body = JSON.parse(raw);
      } catch {
        note({ kind: 'bad-json', path });
      }
      try {
        respond(body, res);
      } catch (error) {
        note({ kind: 'error', path, error: String(error) });
        res.writeHead(500).end(String(error));
      }
      return;
    }
    note({ kind: 'other', method: req.method, path });
    res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":{"message":"not served by the stand-in"}}');
  });
}).listen(port, '0.0.0.0', () => note({ kind: 'listening', port }));
