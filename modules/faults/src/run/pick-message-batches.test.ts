import { expect, test } from 'bun:test';
import { pickMessageBatches } from './pick-message-batches.ts';

test.each<[string, string[], number[]]>([
  ['no lines', [], []],
  ['a few short lines', ['a', 'b', 'c'], [0, 0, 0]],
  [
    '51 short lines',
    Array.from({ length: 51 }, () => 'a'),
    [...Array.from({ length: 50 }, () => 0), 1],
  ],
  ['lines past the character limit', ['a'.repeat(200_000), 'b'.repeat(100_000), 'c'], [0, 1, 1]],
  ['one line past the character limit', ['a'.repeat(300_000)], [0]],
])('it puts %s in batches', (_name, lines, batches) => {
  expect(pickMessageBatches(lines)).toStrictEqual(batches);
});
