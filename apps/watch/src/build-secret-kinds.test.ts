import { expect, test } from 'bun:test';
import { makeGrafanaAlertsKind } from '@stu/alerts-grafana';
import { makeStubKind } from '@stu/faults/test-utils/make-stub-kind';
import { buildMockKindContext } from '@stu/model/test-utils/build-mock-kind-context';
import { buildStubSecrets } from '@stu/model/test-utils/build-stub-secrets';
import { systemClock } from '@zgeoff/std';
import { z } from 'zod';
import { buildSecretKinds } from './build-secret-kinds.ts';

test('it gives the kind every op:// reference read, in a nested object and inside an array', async () => {
  const quota = makeStubKind([[]]);

  const stub = buildStubSecrets({
    'op://vault-test/item-a/credential': 'test-secret-a',
    'op://vault-test/item-b/credential': 'test-secret-b',
  });

  const kinds = buildSecretKinds({ 'quota-anthropic': quota }, stub.secrets);

  await kinds['quota-anthropic']?.(
    {
      sevenPct: 85,
      auth: { token: 'op://vault-test/item-a/credential' },
      slots: [
        { id: 'slot-a', token: 'op://vault-test/item-a/credential' },
        { id: 'slot-b', token: 'op://vault-test/item-b/credential' },
      ],
    },
    buildMockKindContext(),
  );

  expect(quota.mock.calls).toStrictEqual([
    [
      {
        sevenPct: 85,
        auth: { token: 'test-secret-a' },
        slots: [
          { id: 'slot-a', token: 'test-secret-a' },
          { id: 'slot-b', token: 'test-secret-b' },
        ],
      },
      buildMockKindContext(),
    ],
  ]);
});

test('it masks a read value in the key of a fault the kind cannot see', async () => {
  const stub = buildStubSecrets({ 'op://vault-test/item-a/credential': 'test-secret-a' });

  const kinds = buildSecretKinds(
    { stuck: makeStubKind([[{ key: 'test-secret-a', isUnseen: true }]]) },
    stub.secrets,
  );

  const faults = await kinds['stuck']?.(
    { token: 'op://vault-test/item-a/credential' },
    buildMockKindContext(),
  );

  expect(faults).toStrictEqual([{ key: '[secret at token]', isUnseen: true }]);
});

test('it reads a reference that two kinds share once', async () => {
  const stub = buildStubSecrets({ 'op://vault-test/item-a/credential': 'test-secret-a' });

  const kinds = buildSecretKinds(
    { 'alerts-grafana': makeStubKind([[]]), 'alerts-axiom': makeStubKind([[]]) },
    stub.secrets,
  );

  await Promise.all([
    kinds['alerts-grafana']?.(
      { token: 'op://vault-test/item-a/credential' },
      buildMockKindContext(),
    ),
    kinds['alerts-axiom']?.({ token: 'op://vault-test/item-a/credential' }, buildMockKindContext()),
  ]);

  expect(stub.reads).toStrictEqual(['op://vault-test/item-a/credential']);
});

test('it gives the kind params that hold no reference as they are, and reads nothing', async () => {
  const tcp = makeStubKind([[]]);
  const stub = buildStubSecrets({});
  const kinds = buildSecretKinds({ tcp }, stub.secrets);

  await kinds['tcp']?.(
    {
      host: 'tunnel-a.example',
      port: 2222,
      note: 'see op:// refs',
      tags: [null],
    },
    buildMockKindContext(),
  );

  expect(stub.reads).toStrictEqual([]);

  expect(tcp.mock.calls).toStrictEqual([
    [
      { host: 'tunnel-a.example', port: 2222, note: 'see op:// refs', tags: [null] },
      buildMockKindContext(),
    ],
  ]);
});

test('it throws naming the path of the first unread reference, never the reference', async () => {
  const quota = makeStubKind([[]]);
  const stub = buildStubSecrets({ 'op://vault-test/item-a/credential': 'test-secret-a' });
  const kinds = buildSecretKinds({ 'quota-anthropic': quota }, stub.secrets);

  const run = kinds['quota-anthropic']?.(
    {
      slots: [
        { id: 'slot-a', token: 'op://vault-test/item-a/credential' },
        { id: 'slot-b', token: 'op://vault-test/item-missing-b/credential' },
        { id: 'slot-c', token: 'op://vault-test/item-missing-c/credential' },
      ],
    },
    buildMockKindContext(),
  );

  await expect(run).rejects.toThrowWithMessage(
    Error,
    'the secret at slots.1.token: the stub holds no such secret',
  );
});

test('it runs no kind whose params hold an unread reference', async () => {
  const quota = makeStubKind([[]]);
  const stub = buildStubSecrets({});
  const kinds = buildSecretKinds({ 'quota-anthropic': quota }, stub.secrets);

  await Promise.allSettled([
    kinds['quota-anthropic']?.(
      {
        slots: [{ id: 'slot-a', token: 'op://vault-test/item-a/credential' }],
      },
      buildMockKindContext(),
    ),
  ]);

  expect(quota.mock.calls).toStrictEqual([]);
});

test('it masks a read value that a kind puts in a fault key or line', async () => {
  const stub = buildStubSecrets({ 'op://vault-test/item-a/id': 'test-secret-id' });

  const quota = makeStubKind([
    [{ key: 'test-secret-id', line: 'Claude slot test-secret-id is over its limit' }],
  ]);

  const kinds = buildSecretKinds({ 'quota-anthropic': quota }, stub.secrets);

  const faults = await kinds['quota-anthropic']?.(
    { slots: [{ id: 'op://vault-test/item-a/id' }] },
    buildMockKindContext(),
  );

  expect(faults).toStrictEqual([
    { key: '[secret at slots.0.id]', line: 'Claude slot [secret at slots.0.id] is over its limit' },
  ]);
});

test('it keeps the faults of two read values apart once it masks them', async () => {
  const stub = buildStubSecrets({
    'op://vault-test/item-a/id': 'test-secret-a',
    'op://vault-test/item-b/id': 'test-secret-b',
  });

  const quota = makeStubKind([
    [
      { key: 'test-secret-a', line: 'slot test-secret-a is over' },
      { key: 'test-secret-b', line: 'slot test-secret-b is over' },
    ],
  ]);

  const kinds = buildSecretKinds({ 'quota-anthropic': quota }, stub.secrets);

  const faults = await kinds['quota-anthropic']?.(
    {
      slots: [{ id: 'op://vault-test/item-a/id' }, { id: 'op://vault-test/item-b/id' }],
    },
    buildMockKindContext(),
  );

  expect(faults).toStrictEqual([
    { key: '[secret at slots.0.id]', line: 'slot [secret at slots.0.id] is over' },
    { key: '[secret at slots.1.id]', line: 'slot [secret at slots.1.id] is over' },
  ]);
});

test('it masks a read value in the message a kind throws', async () => {
  const stub = buildStubSecrets({ 'op://vault-test/item-a/id': 'test-secret-id' });
  const quota = makeStubKind([new Error('slot test-secret-id: the messages API answered 401')]);
  const kinds = buildSecretKinds({ 'quota-anthropic': quota }, stub.secrets);

  const run = kinds['quota-anthropic']?.(
    { slots: [{ id: 'op://vault-test/item-a/id' }] },
    buildMockKindContext(),
  );

  await expect(run).rejects.toThrowWithMessage(
    Error,
    'slot [secret at slots.0.id]: the messages API answered 401',
  );
});

test('it masks a read value that a kind throws as a bare string', async () => {
  const stub = buildStubSecrets({ 'op://vault-test/item-a/token': 'test-secret-token' });

  const kinds = buildSecretKinds(
    {
      // a request aborted with a string reason throws the string itself, not an Error
      'alerts-grafana': async (params) => {
        const signal = AbortSignal.abort(`bad token ${String(params['token'])}`);

        await Promise.resolve();

        signal.throwIfAborted();

        return [];
      },
    },
    stub.secrets,
  );

  const run = kinds['alerts-grafana']?.(
    { token: 'op://vault-test/item-a/token' },
    buildMockKindContext(),
  );

  await expect(run).rejects.toThrowWithMessage(Error, 'bad token [secret at token]');
});

test('it masks a read value in an unknown param a kind refuses, and keeps the zod issue', async () => {
  const stub = buildStubSecrets({ 'op://vault-test/item-a/host': 'web' });

  const kinds = buildSecretKinds(
    {
      tcp: async (params) => {
        await Promise.resolve();

        z.strictObject({ host: z.string(), port: z.number() }).parse(params);

        return [];
      },
    },
    stub.secrets,
  );

  const run = kinds['tcp']?.(
    { host: 'op://vault-test/item-a/host', port: 2222, webTimeout: 1000 },
    buildMockKindContext(),
  );

  await expect(run).rejects.toMatchObject({
    issues: [
      {
        code: 'unrecognized_keys',
        keys: ['[secret at host]Timeout'],
        path: [],
        message: 'Unrecognized key: "[secret at host]Timeout"',
      },
    ],
  });
});

test('it masks a read value that a kind throws before it returns a promise', async () => {
  const stub = buildStubSecrets({ 'op://vault-test/item-a/token': 'test-secret-token' });

  const kinds = buildSecretKinds(
    {
      'alerts-axiom': (params) => {
        throw new Error(`bad token ${String(params['token'])}`);
      },
    },
    stub.secrets,
  );

  const run = kinds['alerts-axiom']?.(
    { token: 'op://vault-test/item-a/token' },
    buildMockKindContext(),
  );

  await expect(run).rejects.toThrowWithMessage(Error, 'bad token [secret at token]');
});

test('it masks a read value with a quote in an unknown param a kind refuses', async () => {
  const stub = buildStubSecrets({ 'op://vault-test/item-a/host': 'we"b' });

  const kinds = buildSecretKinds(
    {
      tcp: async (params) => {
        await Promise.resolve();

        z.strictObject({ host: z.string() }).parse(params);

        return [];
      },
    },
    stub.secrets,
  );

  const run = kinds['tcp']?.(
    { host: 'op://vault-test/item-a/host', 'we"bTimeout': 1000 },
    buildMockKindContext(),
  );

  await expect(run).rejects.toMatchObject({
    issues: [{ message: 'Unrecognized key: "[secret at host]Timeout"' }],
  });
});

test('it writes a param path that holds $$ into the mask as it is', async () => {
  const stub = buildStubSecrets({ 'op://vault-test/item-a/token': 'test-secret-token' });
  const axiom = makeStubKind([new Error('bad token test-secret-token')]);
  const kinds = buildSecretKinds({ 'alerts-axiom': axiom }, stub.secrets);

  const run = kinds['alerts-axiom']?.(
    { $$: 'op://vault-test/item-a/token' },
    buildMockKindContext(),
  );

  await expect(run).rejects.toThrowWithMessage(Error, 'bad token [secret at $$]');
});

test('it keeps a notice a notice, with a read value masked in its line', async () => {
  const stub = buildStubSecrets({ 'op://vault-test/item-a/credential': 'test-secret-a' });

  const kinds = buildSecretKinds(
    { missed: makeStubKind([[{ key: 'a', line: 'saw test-secret-a', isNotice: true }]]) },
    stub.secrets,
  );

  const faults = await kinds['missed']?.(
    { token: 'op://vault-test/item-a/credential' },
    buildMockKindContext(),
  );

  expect(faults).toStrictEqual([{ key: 'a', line: 'saw [secret at token]', isNotice: true }]);
});

test('it forwards the run context and returns a blind result unchanged', async () => {
  const owner = makeStubKind([
    { isBlind: true, cause: { key: 'down', reason: 'the source is down' } },
  ]);

  const kinds = buildSecretKinds({ owner }, buildStubSecrets({}).secrets);
  const runContext = buildMockKindContext();

  const result = await kinds['owner']?.({}, runContext);

  expect(result).toStrictEqual({
    isBlind: true,
    cause: { key: 'down', reason: 'the source is down' },
  });

  expect(owner.mock.calls[0]?.[1]).toBe(runContext);
});

test('it masks a read value in both fields of a blind result', async () => {
  const stub = buildStubSecrets({ 'op://vault-test/item-a/token': 'test-secret-token' });

  const owner = makeStubKind([
    {
      isBlind: true,
      cause: { key: 'down/test-secret-token', reason: 'refused test-secret-token' },
    },
  ]);

  const kinds = buildSecretKinds({ owner }, stub.secrets);

  const result = await kinds['owner']?.(
    { token: 'op://vault-test/item-a/token' },
    buildMockKindContext(),
  );

  expect(result).toStrictEqual({
    isBlind: true,
    cause: { key: 'down/[secret at token]', reason: 'refused [secret at token]' },
  });
});

test("it throws a kind's param error before it reads a secret, so an unread secret can't hide it", async () => {
  const stub = buildStubSecrets({});
  const kind = makeStubKind([[]]);

  const checked = Object.assign(kind, {
    checkParams: () => {
      throw new Error('the test watch is gone');
    },
  });

  const kinds = buildSecretKinds({ 'alerts-grafana': checked }, stub.secrets);

  const run = kinds['alerts-grafana']?.(
    { watch: 'gone', token: 'op://vault-test/item-missing/credential' },
    buildMockKindContext(),
  );

  await expect(run).rejects.toThrowWithMessage(Error, 'the test watch is gone');

  expect([stub.reads, kind.mock.calls]).toStrictEqual([[], []]);
});

test('it tells a check that still names the agent watch to go, while its token cannot be read', async () => {
  const stub = buildStubSecrets({});

  const kinds = buildSecretKinds(
    {
      'alerts-grafana': makeGrafanaAlertsKind({
        fetch: () => Promise.reject(new Error('the test reads no Grafana')),
        clock: systemClock,
      }),
    },
    stub.secrets,
  );

  const run = kinds['alerts-grafana']?.(
    {
      grafanaURL: 'https://grafana.example.invalid',
      token: 'op://vault-test/item-missing/credential',
      watch: 'agent',
    },
    buildMockKindContext(),
  );

  await expect(run).rejects.toThrow(
    'the agent watch is gone, because boxxy files each agent alert as an item; remove this check from the config',
  );
});
