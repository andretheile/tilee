// What a run gives Ann beside its answer: a request for the builder (bin/board suggest-build), the next
// steps under it (suggest), and words that reach her away from the board (tell).

import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AtWork } from './support/at-work.ts';

describe('suggest-build', () => {
  it('puts the request under the assistant\'s answer, the last one it made', async () => {
    const ann = await AtWork.with();
    const chat = await ann.chat();
    const out = await chat.board(['suggest-build', 'Add a widget with the next trains from the main station']);
    expect(out.stdout, out.stderr).toContain('Suggested to the builder.');
    expect((await chat.board(['suggest-build', 'Add a clock'])).status).toBe(0);
    const long = await chat.board(['suggest-build', 'x'.repeat(2001)]);
    expect(long.status).toBe(2);
    expect(long.stderr).toContain('at most 2000');
    await chat.end('I can ask the builder for that.');
    expect(await ann.answer()).toMatchObject({ text: 'I can ask the builder for that.', suggestion: { request: 'Add a clock' } });
    // The token ends with its run.
    const after = await chat.board(['suggest-build', 'Another']);
    expect(after.status).toBe(1);
    expect(after.stderr).toContain('did not accept the workspace token');
  });

  it('says where it does not work', async () => {
    const ann = await AtWork.with();
    expect((await ann.board(['suggest-build'])).status).toBe(2);
    const outside = await ann.board(['suggest-build', 'Add a clock']);
    expect(outside.status).toBe(1);
    expect(outside.stderr).toContain('works only in an assistant run');
    const builder = await (await ann.builder()).board(['suggest-build', 'Add a clock']);
    expect(builder.status).toBe(1);
    expect(builder.stderr).toContain('This is a builder run: make the change yourself');
  });
});

describe('suggest', () => {
  it('puts one to three next steps under the answer of a chat, the builder\'s too', async () => {
    const ann = await AtWork.with();
    for (const [conversation, run] of [['assistant', await ann.chat()], ['builder', await ann.builder()]] as const) {
      const out = await run.board(['suggest', 'Yes, add the chart', 'No, keep it as it is']);
      expect(out.stdout, out.stderr).toContain('Shown under your answer as 2 buttons; a press sends that text as the user\'s message.');
      await run.end('Shall I add a chart?');
      expect(await ann.answer(conversation)).toMatchObject({ text: 'Shall I add a chart?', next: ['Yes, add the chart', 'No, keep it as it is'] });
    }
  });

  it('takes one line of plain text of at most 80 characters for each, no more than three, and none twice', async () => {
    const chat = await (await AtWork.with()).chat();
    const cases: [string[], string][] = [
      [[], 'suggest needs one to three texts'],
      [['  '], 'suggest needs one to three texts'],
      [['a', 'b', 'c', 'd'], 'At most 3 suggestions'],
      [['x'.repeat(81)], 'has 81 characters; at most 80'],
      [['Yes\nand more'], 'holds a line break, a control character or one that changes the direction of text'],
      [['Yes \u202eesrever'], 'one that changes the direction of text'],
      [['Yes', 'Yes'], 'Each suggestion once.'],
    ];
    for (const [texts, says] of cases) {
      const out = await chat.board(['suggest', ...texts]);
      expect(out.status, JSON.stringify(texts)).toBe(2);
      expect(out.stderr, JSON.stringify(texts)).toContain(says);
    }
    // Counted as a person counts them.
    expect((await chat.board(['suggest', '\u{1F600}'.repeat(80)])).status).toBe(0);
  });

  it('works in a routine\'s run, which is told that its answer goes to her phone without the buttons', async () => {
    const ann = await AtWork.with(undefined, { phone: true });
    const onBoard = await ann.routine();
    const out = await onBoard.board(['suggest', 'Show me more']);
    expect(out.stdout, out.stderr).toContain('Shown under your answer as a button');
    expect(out.stdout).not.toContain('also goes to the user');
    await onBoard.end('How is your knee?');
    const run = await ann.routine({ tell: ['telegram'] });
    const both = await run.board(['suggest', 'Knee is fine', 'Still hurts']);
    expect(both.stdout, both.stderr).toContain('This routine\'s answer also goes to the user by Telegram, without the buttons: it must read as a question by itself.');
    await run.end('How is your knee?');
  });

  it('says that it works in a run alone', async () => {
    const outside = await (await AtWork.with()).board(['suggest', 'Show me more']);
    expect(outside.status).toBe(1);
    expect(outside.stderr).toContain('works only in a run started by the board\'s chat');
  });
});

describe('tell', () => {
  it('sends the assistant\'s words, and files beside them, to her phone, and says where they went', async () => {
    const ann = await AtWork.with(undefined, { phone: true });
    const chat = await ann.chat();
    const sent = await chat.board(['tell', 'Your train is cancelled.']);
    expect(sent.stdout, sent.stderr).toContain('Sent by Telegram.');
    expect(await ann.told()).toEqual([expect.stringContaining('Your train is cancelled.')]);

    const missing = await chat.board(['tell', 'See the plot', '--file', '/files/no-such-plot.png']);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('Cannot read "/files/no-such-plot.png"');
    // A run has no right of its own to give her a file: in a workspace its runner does it for the run.
    ann.repository.write('plot.png', 'no picture');
    const plot = ['--file', path.join(ann.repository.dir, 'plot.png')];
    expect((await chat.board(['tell', 'See the plot', ...plot])).status).toBe(1);
    expect((await chat.board(['tell', 'Five files', ...plot, ...plot, ...plot, ...plot, ...plot])).status).toBe(2);
    expect((await chat.board(['tell', 'x'.repeat(8001)])).status).toBe(2);
    expect((await chat.board(['tell'])).status).toBe(2);
    expect(await ann.told()).toHaveLength(1);
  });

  it('is refused where she chose no place for it, in a builder\'s run and outside a run', async () => {
    const ann = await AtWork.with();
    const nowhere = await (await ann.chat()).board(['tell', 'Hello']);
    expect(nowhere.status).toBe(1);
    expect(nowhere.stderr).toContain('has not chosen anywhere for the assistant to tell them things');
    const builder = await (await ann.builder()).board(['tell', 'Hello']);
    expect(builder.status).toBe(1);
    expect(builder.stderr).toContain('the builder tells the user nothing outside the board');
    const outside = await ann.board(['tell', 'Hello']);
    expect(outside.status).toBe(1);
    expect(outside.stderr).toContain('A script or a job tells the user nothing');
  });
});
