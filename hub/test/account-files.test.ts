// How the store of every account's files is asked (account-files.ts): the order of its answers, and its end.

import { afterAll, describe, expect, it } from 'vitest';
import { AccountFiles } from '../src/account-files.ts';
import { DataStore } from '../src/store.ts';
import { idFor, removeTempDirs, tempDir } from './helpers.ts';

afterAll(removeTempDirs);

describe('the store of the accounts', () => {
  it('answers one account in the order it was asked, whatever others ask at once', async () => {
    const files = new AccountFiles(await tempDir('files-'));
    const store = new DataStore(files);
    const accounts = ['anna', 'ben', 'cleo', 'dora', 'emil'].map((name) => idFor(name));
    const answered = new Map(accounts.map((account) => [account, [] as number[]]));
    const asked = Array.from({ length: 400 }, (_, n) => n);
    // By turns a write, a read of what it wrote, a short question and one that fails, so that some
    // take longer than others.
    const questions = [
      (account: string, n: number) => store.write(account, 'notes', JSON.stringify({ n, text: 'x'.repeat(5000) })),
      (account: string, n: number) => store.get(account, 'notes').then((kept) => expect(JSON.parse(kept!.json)).toMatchObject({ n: n - 1 })),
      (account: string) => store.usage(account),
      (account: string) => expect(files.ask(account, 'no such question')).rejects.toThrow(),
    ];
    await Promise.all(
      asked.flatMap((n) =>
        accounts.map(async (account) => {
          await questions[n % questions.length]!(account, n);
          answered.get(account)!.push(n);
        }),
      ),
    );
    for (const account of accounts) expect(answered.get(account), account).toEqual(asked);
    await files.close();
  });

  it('answers what was asked before it is closed, and nothing after', async () => {
    const files = new AccountFiles(await tempDir('files-'));
    const store = new DataStore(files);
    const written = store.write(idFor('anna'), 'notes', '{"n":1}');
    const closed = files.close();
    await expect(store.get(idFor('anna'), 'notes')).rejects.toThrow('closed');
    expect((await written).ok).toBe(true);
    await closed;
    await expect(files.sweep()).rejects.toThrow('closed');
  });
});
