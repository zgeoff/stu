import { expect, test } from 'bun:test';
import { buildMockKindContext } from '@stu/model/test-utils/build-mock-kind-context';
import { createProbeNet } from './create-probe-net.ts';
import { makeTCPKind } from './make-tcp-kind.ts';
import { startStubTCP } from './test-utils/start-stub-tcp.ts';

function setupTest() {
  return { kind: makeTCPKind(createProbeNet()) };
}

test('it sees one fault keyed by host and port when the port gives no answer', async () => {
  const ctx = setupTest();
  const listener = startStubTCP();

  await listener.stop();

  const faults = await ctx.kind({ host: '127.0.0.1', port: listener.port }, buildMockKindContext());

  expect(faults).toStrictEqual([
    { key: `127.0.0.1:${listener.port}`, line: `no answer from 127.0.0.1:${listener.port}` },
  ]);
});

test('it sees no fault when the port takes the connection', async () => {
  const ctx = setupTest();
  const listener = startStubTCP();

  const faults = await ctx.kind({ host: '127.0.0.1', port: listener.port }, buildMockKindContext());

  expect(faults).toStrictEqual([]);
});

test('it throws on params without a port', async () => {
  const ctx = setupTest();

  await expect(ctx.kind({ host: '127.0.0.1' }, buildMockKindContext())).rejects.toThrow();
});

test('it throws an unrecognized_keys issue that names an unknown param', async () => {
  const ctx = setupTest();

  await expect(
    ctx.kind({ host: '127.0.0.1', port: 2222, timeoutMS: 1000 }, buildMockKindContext()),
  ).rejects.toMatchObject({
    issues: [
      {
        code: 'unrecognized_keys',
        keys: ['timeoutMS'],
        message: 'Unrecognized key: "timeoutMS"',
      },
    ],
  });
});
