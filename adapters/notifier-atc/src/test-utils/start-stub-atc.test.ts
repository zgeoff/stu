import { expect, onTestFinished, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SESSION_DESCRIPTOR_SCHEMA } from '@atcx/contract';
import { z } from 'zod';
import { createAtcClient } from '../create-atc-client.ts';
import { startStubAtc } from './start-stub-atc.ts';
import type { StubAtcRules } from './start-stub-atc.ts';

async function setupTest() {
  const folder = await mkdtemp(join(tmpdir(), 'stu-test-'));

  onTestFinished(() => rm(folder, { recursive: true, force: true }));

  return {
    startAtc: async (rules: StubAtcRules) => {
      const atc = await startStubAtc(folder, rules);

      onTestFinished(() => atc.stop());

      return {
        atc,
        client: createAtcClient({
          socketPath: atc.socketPath,
          client: 'stu-watch/0.1.0',
          timeoutMs: 1000,
        }),
      };
    },
  };
}

test('it records the hello that comes before each call', async () => {
  const ctx = await setupTest();

  const stub = await ctx.startAtc({
    major: 10,
    unknownLost: [],
    unknownStored: [],
    dropFirstReply: [],
    refusedKeys: {},
    messageReadRefusal: null,
    sendAnswer: null,
    sessions: [],
  });

  await stub.client.read((procedures) => procedures.message.get({ message: 'm-1' }));

  expect(stub.atc.hellos).toStrictEqual([
    { client: 'stu-watch/0.1.0', protocol: 16, major: 10, auth: { scheme: 'none' } },
  ]);
});

test('it refuses a hello that names another contract major with protocol_mismatch', async () => {
  const ctx = await setupTest();

  const stub = await ctx.startAtc({
    major: 9,
    unknownLost: [],
    unknownStored: [],
    dropFirstReply: [],
    refusedKeys: {},
    messageReadRefusal: null,
    sendAnswer: null,
    sessions: [],
  });

  const answer = await stub.client.read((procedures) => procedures.message.get({ message: 'm-1' }));

  expect(answer).toStrictEqual({
    kind: 'refused',
    code: 'protocol_mismatch',
    data: { daemonMajor: 9, clientMajor: 10 },
  });

  expect(stub.atc.requests).toStrictEqual([]);
});

test('it answers a resend of a key it holds with the first send message', async () => {
  const ctx = await setupTest();

  const stub = await ctx.startAtc({
    major: 10,
    unknownLost: [],
    unknownStored: [],
    dropFirstReply: [],
    refusedKeys: {},
    messageReadRefusal: null,
    sendAnswer: null,
    sessions: [],
  });

  await stub.client.write((procedures) =>
    procedures.session.message({
      session: 's1',
      text: 'hi',
      from: 'stu-watch',
      idempotencyKey: 'k1',
    }),
  );

  const replay = await stub.client.write((procedures) =>
    procedures.session.message({
      session: 's1',
      text: 'hi',
      from: 'stu-watch',
      idempotencyKey: 'k1',
    }),
  );

  expect(replay).toStrictEqual({ kind: 'answered', body: { message: 'm-1', status: 'queued' } });
});

test('it stores a message once when its key is sent twice', async () => {
  const ctx = await setupTest();

  const stub = await ctx.startAtc({
    major: 10,
    unknownLost: [],
    unknownStored: [],
    dropFirstReply: [],
    refusedKeys: {},
    messageReadRefusal: null,
    sendAnswer: null,
    sessions: [],
  });

  await stub.client.write((procedures) =>
    procedures.session.message({
      session: 's1',
      text: 'hi',
      from: 'stu-watch',
      idempotencyKey: 'k1',
    }),
  );

  await stub.client.write((procedures) =>
    procedures.session.message({
      session: 's1',
      text: 'hi',
      from: 'stu-watch',
      idempotencyKey: 'k1',
    }),
  );

  expect(stub.atc.stored).toStrictEqual([
    { id: 'm-1', session: 's1', text: 'hi', from: 'stu-watch', idempotencyKey: 'k1' },
  ]);
});

test('it answers idempotency_conflict for a held key sent to another session', async () => {
  const ctx = await setupTest();

  const stub = await ctx.startAtc({
    major: 10,
    unknownLost: [],
    unknownStored: [],
    dropFirstReply: [],
    refusedKeys: {},
    messageReadRefusal: null,
    sendAnswer: null,
    sessions: [],
  });

  await stub.client.write((procedures) =>
    procedures.session.message({
      session: 's1',
      text: 'hi',
      from: 'stu-watch',
      idempotencyKey: 'k1',
    }),
  );

  const conflict = await stub.client.write((procedures) =>
    procedures.session.message({
      session: 's2',
      text: 'hi',
      from: 'stu-watch',
      idempotencyKey: 'k1',
    }),
  );

  expect(conflict).toStrictEqual({ kind: 'refused', code: 'idempotency_conflict', data: {} });
});

test('it answers bad_args for a message it does not hold', async () => {
  const ctx = await setupTest();

  const stub = await ctx.startAtc({
    major: 10,
    unknownLost: [],
    unknownStored: [],
    dropFirstReply: [],
    refusedKeys: {},
    messageReadRefusal: null,
    sendAnswer: null,
    sessions: [],
  });

  const miss = await stub.client.read((procedures) => procedures.message.get({ message: 'm-9' }));

  expect(miss).toStrictEqual({ kind: 'refused', code: 'bad_args', data: {} });
});

test('it closes the connection without an answer to a send whose reply it drops', async () => {
  const ctx = await setupTest();

  const stub = await ctx.startAtc({
    major: 10,
    unknownLost: [],
    unknownStored: [],
    dropFirstReply: [0],
    refusedKeys: {},
    messageReadRefusal: null,
    sendAnswer: null,
    sessions: [],
  });

  const answer = await stub.client.write((procedures) =>
    procedures.session.message({
      session: 's1',
      text: 'hi',
      from: 'stu-watch',
      idempotencyKey: 'k1',
    }),
  );

  expect(answer).toStrictEqual({
    kind: 'unreached',
    reason: 'the connection closed',
  });
});

test('it stores a message whose reply it drops', async () => {
  const ctx = await setupTest();

  const stub = await ctx.startAtc({
    major: 10,
    unknownLost: [],
    unknownStored: [],
    dropFirstReply: [0],
    refusedKeys: {},
    messageReadRefusal: null,
    sendAnswer: null,
    sessions: [],
  });

  await stub.client.write((procedures) =>
    procedures.session.message({
      session: 's1',
      text: 'hi',
      from: 'stu-watch',
      idempotencyKey: 'k1',
    }),
  );

  expect(stub.atc.stored).toStrictEqual([
    { id: 'm-1', session: 's1', text: 'hi', from: 'stu-watch', idempotencyKey: 'k1' },
  ]);
});

test('it refuses a key with the code its rules give', async () => {
  const ctx = await setupTest();

  const stub = await ctx.startAtc({
    major: 10,
    unknownLost: [],
    unknownStored: [],
    dropFirstReply: [],
    refusedKeys: { 0: 'no_such_session' },
    messageReadRefusal: null,
    sendAnswer: null,
    sessions: [],
  });

  const refusal = await stub.client.write((procedures) =>
    procedures.session.message({
      session: 's-stu',
      text: 'FAULT a',
      from: 'stu-watch',
      idempotencyKey: 'k-1',
    }),
  );

  expect(refusal).toStrictEqual({ kind: 'refused', code: 'no_such_session', data: {} });
});

test('it stores nothing for a key it refuses', async () => {
  const ctx = await setupTest();

  const stub = await ctx.startAtc({
    major: 10,
    unknownLost: [],
    unknownStored: [],
    dropFirstReply: [],
    refusedKeys: { 0: 'no_such_session' },
    messageReadRefusal: null,
    sendAnswer: null,
    sessions: [],
  });

  await stub.client.write((procedures) =>
    procedures.session.message({
      session: 's-stu',
      text: 'FAULT a',
      from: 'stu-watch',
      idempotencyKey: 'k-1',
    }),
  );

  expect(stub.atc.stored).toStrictEqual([]);
});

test('it answers every message read with the refusal its rules give', async () => {
  const ctx = await setupTest();

  const stub = await ctx.startAtc({
    major: 10,
    unknownLost: [],
    unknownStored: [],
    dropFirstReply: [],
    refusedKeys: {},
    messageReadRefusal: 'unauthorized',
    sendAnswer: null,
    sessions: [],
  });

  const refusal = await stub.client.read((procedures) =>
    procedures.message.get({ message: 'm-1' }),
  );

  expect(refusal).toStrictEqual({ kind: 'refused', code: 'unauthorized', data: {} });
});

test('it answers each send it takes with the body its rules give', async () => {
  const ctx = await setupTest();

  const stub = await ctx.startAtc({
    major: 10,
    unknownLost: [],
    unknownStored: [],
    dropFirstReply: [],
    refusedKeys: {},
    messageReadRefusal: null,
    sendAnswer: { accepted: true },
    sessions: [],
  });

  const answer = await stub.client.write((procedures) =>
    procedures.session.message({
      session: 's-stu',
      text: 'FAULT a',
      from: 'stu-watch',
      idempotencyKey: 'k-1',
    }),
  );

  expect(answer).toStrictEqual({ kind: 'answered', body: { accepted: true } });
});

test('it answers /session/list with the descriptor of each session its rules hold', async () => {
  const ctx = await setupTest();

  const stub = await ctx.startAtc({
    major: 10,
    unknownLost: [],
    unknownStored: [],
    dropFirstReply: [],
    refusedKeys: {},
    messageReadRefusal: null,
    sendAnswer: null,
    sessions: [
      { descriptor: { id: 's1-k9q1r', name: 'build-lane' }, lastActivityAt: 5, events: [] },
    ],
  });

  const answer = await stub.client.read((procedures) => procedures.session.list({}));

  expect(answer).toStrictEqual({
    kind: 'answered',
    body: { sessions: [{ id: 's1-k9q1r', name: 'build-lane' }] },
  });
});

test('it answers /session/list with a recorded descriptor that the atc session schema accepts', async () => {
  const ctx = await setupTest();

  const stub = await ctx.startAtc({
    major: 10,
    unknownLost: [],
    unknownStored: [],
    dropFirstReply: [],
    refusedKeys: {},
    messageReadRefusal: null,
    sendAnswer: null,
    sessions: [
      {
        descriptor: {
          id: 's1-k9q1r',
          name: 'build-lane',
          cwd: '/tmp/stu-test/work',
          state: 'working',
          lastMsg: 'reading the tests',
          agent: 'claude',
          pinned: false,
          lastAttachedAt: 1_794_900_000_000,
          repoRoot: '/tmp/stu-test/work',
          namedBy: 'user',
          createdAt: 1_794_800_000_000,
          mode: 'pty',
          alive: true,
          canEject: false,
          locator: { daemonID: 'daemon-test', targetID: 'local' },
          lifecycle: { desired: 'run', vm: 'none', harness: 'exited', attachment: 'local' },
        },
        lastActivityAt: 1_794_900_000_000,
        events: [],
      },
    ],
  });

  const answer = await stub.client.read((procedures) => procedures.session.list({}));

  const listAnswerSchema = z.object({
    kind: z.literal('answered'),
    body: z.object({ sessions: z.array(SESSION_DESCRIPTOR_SCHEMA) }),
  });

  expect(listAnswerSchema.safeParse(answer).success).toBeTrue();
});

test('it answers /session/get with the session and its last activity', async () => {
  const ctx = await setupTest();

  const stub = await ctx.startAtc({
    major: 10,
    unknownLost: [],
    unknownStored: [],
    dropFirstReply: [],
    refusedKeys: {},
    messageReadRefusal: null,
    sendAnswer: null,
    sessions: [
      { descriptor: { id: 's1-k9q1r', name: 'build-lane' }, lastActivityAt: 5, events: [] },
    ],
  });

  const answer = await stub.client.read((procedures) =>
    procedures.session.get({ session: 's1-k9q1r' }),
  );

  expect(answer).toStrictEqual({
    kind: 'answered',
    body: {
      session: { id: 's1-k9q1r', name: 'build-lane' },
      prompt: null,
      lastActivityAt: 5,
      pending: null,
      result: null,
      sessionRecord: null,
      turn: null,
    },
  });
});

test('it answers /events/read with the events of the session', async () => {
  const ctx = await setupTest();

  const stub = await ctx.startAtc({
    major: 10,
    unknownLost: [],
    unknownStored: [],
    dropFirstReply: [],
    refusedKeys: {},
    messageReadRefusal: null,
    sendAnswer: null,
    sessions: [
      {
        descriptor: { id: 's1-k9q1r', name: 'build-lane' },
        lastActivityAt: 5,
        events: [{ at: 5, kind: 'message-queued' }],
      },
    ],
  });

  const answer = await stub.client.read((procedures) =>
    procedures.events.read({ session: 's1-k9q1r' }),
  );

  expect(answer).toStrictEqual({
    kind: 'answered',
    body: { events: [{ at: 5, kind: 'message-queued' }], cursor: 'c-1', more: false },
  });
});

test('it answers bad_args for a session it does not hold', async () => {
  const ctx = await setupTest();

  const stub = await ctx.startAtc({
    major: 10,
    unknownLost: [],
    unknownStored: [],
    dropFirstReply: [],
    refusedKeys: {},
    messageReadRefusal: null,
    sendAnswer: null,
    sessions: [],
  });

  const answer = await stub.client.read((procedures) => procedures.session.get({ session: 's9' }));

  expect(answer).toStrictEqual({ kind: 'refused', code: 'bad_args', data: {} });
});

test('it rejects its stop with the failure of a request it could not answer', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'stu-test-'));

  onTestFinished(() => rm(folder, { recursive: true, force: true }));

  const atc = await startStubAtc(folder, {
    major: 10,
    unknownLost: [],
    unknownStored: [],
    dropFirstReply: [],
    refusedKeys: {},
    messageReadRefusal: null,
    sendAnswer: null,
    get sessions(): never {
      throw new Error('the sessions rule is broken');
    },
  });

  const client = createAtcClient({
    socketPath: atc.socketPath,
    client: 'stu-watch/0.1.0',
    timeoutMs: 1000,
  });

  await client.read((procedures) => procedures.session.list({}));

  await expect(atc.stop()).rejects.toThrow('the sessions rule is broken');
});

test('it stops with no work left after it drops a reply', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'stu-test-'));

  onTestFinished(() => rm(folder, { recursive: true, force: true }));

  const atc = await startStubAtc(folder, {
    major: 10,
    unknownLost: [],
    unknownStored: [],
    dropFirstReply: [0],
    refusedKeys: {},
    messageReadRefusal: null,
    sendAnswer: null,
    sessions: [],
  });

  const client = createAtcClient({
    socketPath: atc.socketPath,
    client: 'stu-watch/0.1.0',
    timeoutMs: 1000,
  });

  await client.write((procedures) =>
    procedures.session.message({
      session: 's1',
      text: 'hi',
      from: 'stu-watch',
      idempotencyKey: 'k1',
    }),
  );

  await expect(atc.stop()).resolves.toBeUndefined();
});
