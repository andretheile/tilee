import { expect, it } from 'vitest';
import { Recent } from '../src/recent.ts';

it('keeps what was used last within its bound, and the newest always', () => {
  const recent = new Recent<string>(10, (value) => value.length);
  recent.set('a', '1234');
  recent.set('b', '1234');
  expect(recent.get('a')).toBe('1234');
  recent.set('c', '1234');
  expect([recent.get('a'), recent.get('b'), recent.get('c')]).toEqual(['1234', undefined, '1234']);
  // A value set anew counts once, with what it costs now.
  recent.set('c', '123456');
  expect([recent.get('a'), recent.get('c')]).toEqual(['1234', '123456']);
  recent.delete('a');
  recent.set('d', '1234');
  expect([recent.get('c'), recent.get('d')]).toEqual(['123456', '1234']);
  recent.set('e', '123456789012');
  expect([recent.get('c'), recent.get('d'), recent.get('e')]).toEqual([undefined, undefined, '123456789012']);
});
