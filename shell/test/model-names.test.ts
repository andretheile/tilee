import { describe, expect, it } from 'vitest';
import { modelTitle, money } from '../src/words/model-names.ts';

describe('a model of the server', () => {
  it.each([
    ['claude-sonnet-5.6', 'Claude Sonnet 5.6'],
    ['org/qwen4:35b', 'Qwen4 35B'],
    ['gpt-oss-20b', 'GPT OSS 20B'],
    ['qwen4:latest', 'Qwen4'],
    ['latest', 'latest'],
  ])('%s is called %s', (name, title) => expect(modelTitle(name)).toBe(title));

  it('costs dollars, with cents only where there are some', () => {
    expect([5, 1.3, 0, 0.075, 0.1].map(money)).toEqual(['$5', '$1.30', '$0', '$0.075', '$0.10']);
  });
});
