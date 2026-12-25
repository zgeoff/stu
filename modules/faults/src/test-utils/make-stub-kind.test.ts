import { expect, test } from 'bun:test';
import { buildMockKindContext } from '@stu/model/test-utils/build-mock-kind-context';
import { makeStubKind } from './make-stub-kind.ts';

test('it gives each answer in turn', async () => {
  const kind = makeStubKind([
    [{ key: 'k', line: 'down' }],
    { isBlind: true, cause: { key: 'down', reason: 'the source is down' } },
  ]);

  await kind({}, buildMockKindContext());

  const second = await kind({}, buildMockKindContext());

  expect(second).toStrictEqual({
    isBlind: true,
    cause: { key: 'down', reason: 'the source is down' },
  });
});

test('it rejects with the error answer', async () => {
  const kind = makeStubKind([new Error('cannot look')]);

  await expect(kind({}, buildMockKindContext())).rejects.toThrow('cannot look');
});

test('it throws once its answers run out', async () => {
  const kind = makeStubKind([]);

  await expect(kind({}, buildMockKindContext())).rejects.toThrow('ran out');
});
