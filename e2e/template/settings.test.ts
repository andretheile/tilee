// bin/board settings: what an agent proposes, asks for and hands over stands under its answer, and changes
// nothing. Only what Ann presses on her page does.

import { beforeEach, describe, expect, it } from 'vitest';
import type { AskedSettingsResponse } from '../../shell/src/shared/types.ts';
import { AtWork, type Run } from './support/at-work.ts';
import { Repository } from './support/repository.ts';

let ann: AtWork;

beforeEach(async () => {
  const repository = Repository.withTiles();
  repository.tile('forecast', { manifest: { refresh: { command: './refresh.sh', every: '1h', secrets: ['WEATHER_KEY'] } }, scripts: { 'refresh.sh': '#!/bin/sh\n' } });
  ann = await AtWork.with(repository, { phone: true });
});

const settings = async (run: Run, ...args: string[]) => {
  const { status, stdout, stderr } = await run.board(['settings', ...args]);
  expect(status, stderr).toBe(0);
  return stdout;
};
const proposals = async () => (await ann.page<AskedSettingsResponse>('GET', '/api/chat/settings')).proposals;

describe('the settings', () => {
  it('are listed with what each can be, and with the pages where the rest is decided', async () => {
    const list = await settings(await ann.chat());
    expect(list).toMatch(/^ {2}language +en {2}one of en, de$/m);
    expect(list).toMatch(/^ {2}timezone +\S+ {2}such as Europe\/Berlin$/m);
    expect(list).toMatch(/^ {2}model\.assistant +default.* {2}one of default, .*opus/m);
    expect(list).toMatch(/^ {2}mail\.on +cannot be changed: /m);
    expect(list).toMatch(/^ {2}messages +\S/m);
    expect(await settings(await ann.builder(), 'how')).toContain('Never ask for one in words');
  });

  it('stay as they are while a proposal waits for her', async () => {
    const run = await ann.chat();
    const said = await settings(run, 'set', 'language=de', 'model.assistant=opus-next');
    expect(said).toContain('Proposed under your answer: language en -> de, model.assistant default -> opus-next.');
    expect(said).toContain('Nothing has changed yet');
    expect(said).toContain('No list has the model opus-next');
    expect(said).not.toContain('from their phone');
    expect(await proposals()).toMatchObject([{ run: run.id, became: null, changes: [{ name: 'language', now: 'en', value: 'de' }, { name: 'model.assistant', now: 'default', value: 'opus-next' }] }]);
    expect(await settings(run)).toMatch(/^ {2}language +en /m);
  });

  it('are changed on her board alone, which the agent has to say to who writes from a phone', async () => {
    expect(await settings(await ann.phoned('Please speak German'), 'set', 'language=de')).toContain('say that it waits in the chat on their board');
  });

  it('that only she decides are a page that the agent hands over', async () => {
    const run = await ann.chat();
    expect(await settings(run, 'open', 'models-and-internet')).toContain('a button that opens this page of the settings (models-and-internet)');
    await run.end();
    expect(await ann.answer()).toMatchObject({ pages: ['models-and-internet'] });
  });

  it('have a reason where nothing can be proposed', async () => {
    const run = await ann.chat();
    const wrong = async (args: string[], who: Pick<Run, 'board'> = run) => {
      const { status, stderr } = await who.board(['settings', ...args]);
      return `${status} ${stderr}`;
    };
    expect(await wrong(['set', 'mail.on=on'])).toMatch(/^1 .*mail\.on cannot be changed[\s\S]*the pages to hand over/);
    expect(await wrong(['set', 'language=de'], ann)).toMatch(/^1 .*BOARD_RUN is not set/);
    for (const args of [['set'], ['set', 'language'], ['set', 'language=de', 'language=en'], ['open'], ['open', 'look', 'messages'], ['change']]) expect(await wrong(args), args.join(' ')).toMatch(/^2 /);
    await run.end();
    expect(await wrong(['set', 'language=de'], await ann.routine())).toMatch(/^1 .*a routine's run has nobody to ask/);
    expect(await proposals()).toEqual([]);
  });
});

describe('a key', () => {
  it('is asked for by the name that a tile has for it', async () => {
    expect(await settings(await ann.builder(), 'key', 'WEATHER_KEY')).toContain('Under your answer the user gets a field for WEATHER_KEY, which "forecast" uses. You never see the value.');
    const unknown = await (await ann.chat()).board(['settings', 'key', 'BANK_PASSWORD']);
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toContain('A key is for a script of a widget');
  });

  it('is never repeated when an agent gives its value', async () => {
    const run = await ann.chat();
    for (const args of [['WEATHER_KEY', 'sk-s3cret'], ['WEATHER_KEY=sk-s3cret'], ['sk-s3cret']]) {
      const { status, stdout, stderr } = await run.board(['settings', 'key', ...args]);
      expect(status, args.join(' ')).toBe(2);
      expect(stderr).toContain('takes the name of one key and nothing else, never its value');
      expect(stdout + stderr).not.toContain('s3cret');
    }
  });
});
