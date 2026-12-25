#!/usr/bin/env node
// The command {command} of the project {project}, written by the runner. Nothing of the project runs
// here: this asks the runner through bin/board's socket, and the runner runs the command as the
// project's fenced command user (board-command): no standard input, no network, at most
// 60 seconds, its output cut at 256 KB and its error output at its last 8 KB.
'use strict';
const PROJECT = "{project}";
const COMMAND = "{command}";
const fail = (code, text) => { process.stderr.write(COMMAND + ': ' + text + '\n'); process.exitCode = code; };
(async () => {
  const http = await import('node:http');
  const os = await import('node:os');
  const body = JSON.stringify({ args: process.argv.slice(2) });
  const socketPath = (process.env.BOARD_SOCKET || '').trim() || "/run/board/runner/board.sock";
  const req = http.request({ socketPath, agent: false, method: 'POST', path: '/runner/projects/' + PROJECT + '/run/' + COMMAND,
    headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (res) => {
    const chunks = [];
    res.on('data', (chunk) => chunks.push(chunk));
    res.on('error', (e) => fail(126, 'the runner\'s answer broke off (' + (e.code || e.message) + ')'));
    res.on('end', () => {
      let a = null;
      try { a = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { a = null; }
      if (!a || typeof a !== 'object') return fail(126, 'the runner gave no answer it could read (' + res.statusCode + ')');
      if (res.statusCode !== 200) return fail(a.error && a.error.code === 'no_command' ? 127 : 126, String((a.error && a.error.message) || 'the runner did not run it (' + res.statusCode + ')'));
      process.stdout.write(String(a.stdout || ''));
      if (a.stderr) process.stderr.write(String(a.stderr));
      if (a.cut) process.stderr.write(COMMAND + ': its output was longer than 256 KB and is cut there\n');
      if (a.timedOut) return fail(124, 'stopped after ' + a.limit + ' seconds, the longest a project\'s command may run');
      if (typeof a.exit === 'number') { process.exitCode = a.exit; return; }
      const n = a.signal && os.constants.signals[a.signal];
      fail(n ? 128 + n : 1, 'ended by ' + (a.signal || 'a cause the runner did not learn'));
    });
  });
  req.setTimeout(120000, () => req.destroy(new Error('no answer within 120 seconds')));
  req.on('error', (e) => fail(126, 'cannot reach the runner at ' + socketPath + ' (' + (e.code || e.message) + ')'));
  req.end(body);
})();
