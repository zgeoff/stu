import { once } from 'node:events';
import { createServer } from 'node:net';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { ORPCError, RPCSerializer } from '@orpc/client';
import { parseStandardUrl } from '@standard-server/core';
import type { StandardLazyRequest, StandardResponse } from '@standard-server/core';
import {
  ServerPeer,
  decodePeerMessage,
  encodePeerMessage,
  isClientPeerSendMessage,
} from '@standard-server/peer';
import { createBackgroundWork } from '@zgeoff/std';
import invariant from 'tiny-invariant';
import { match } from 'ts-pattern';
import { z } from 'zod';

export interface StubAtcSession {
  // the session as /session/list answers it
  readonly descriptor: Readonly<Record<string, unknown>> & { readonly id: string };
  readonly lastActivityAt: number;

  // the events /events/read answers with for the session
  readonly events: readonly Readonly<Record<string, unknown>>[];
}

// How the stub daemon treats each idempotency key, by the order it first sees the key: 0 is the
// first key sent.
export interface StubAtcRules {
  // the contract major version the stub speaks; a hello that names another gets protocol_mismatch
  readonly major: number;

  // answered outcome_unknown on every send, with no message stored
  readonly unknownLost: readonly number[];

  // stored on the first send, then answered outcome_unknown on every send
  readonly unknownStored: readonly number[];

  // stored on the first send, whose reply the stub drops by closing the connection
  readonly dropFirstReply: readonly number[];

  // answered on every send with the error code given, with no data and no message stored
  readonly refusedKeys: Readonly<Record<number, string>>;

  // the error code every /message/get answers with; null: answer each read from the messages held
  readonly messageReadRefusal: string | null;

  // the body every send that atc takes is answered with; null: the message id and its status
  readonly sendAnswer: Readonly<Record<string, unknown>> | null;

  // the sessions /session/list answers with, in order, and /session/get answers for by id
  readonly sessions: readonly StubAtcSession[];
}

export interface StoredMessage {
  readonly id: string;
  readonly session: string;
  readonly text: string;
  readonly from: string;
  readonly idempotencyKey: string;
}

export interface StubAtcRequest {
  readonly path: string;
  readonly input: Readonly<Record<string, unknown>>;
}

// What the stub does with one request: answer it, refuse it, or close the connection without a
// response.
type StubAtcReply =
  | { readonly kind: 'answer'; readonly body: unknown }
  | {
      readonly kind: 'refuse';
      readonly code: string;
      readonly data: Readonly<Record<string, unknown>>;
      readonly thenClose: boolean;
    }
  | { readonly kind: 'drop' };

const MESSAGE_INPUT_SCHEMA = z.object({
  session: z.string(),
  text: z.string(),
  from: z.string(),
  idempotencyKey: z.string(),
});

// A fake atc daemon on a unix socket in the folder, speaking oRPC's peer messages as atc does. It
// records each hello and request, stores each message, and replays a key it holds, as atc does.
export async function startStubAtc(folder: string, rules: StubAtcRules) {
  const hellos: Readonly<Record<string, unknown>>[] = [];
  const requests: StubAtcRequest[] = [];
  const stored: StoredMessage[] = [];
  const keys: string[] = [];

  const dropped = new Set<string>();

  const replyToMessage = (input: Readonly<Record<string, unknown>>): StubAtcReply => {
    const message = MESSAGE_INPUT_SCHEMA.parse(input);

    if (!keys.includes(message.idempotencyKey)) {
      keys.push(message.idempotencyKey);
    }

    const order = keys.indexOf(message.idempotencyKey);
    const held = stored.find((entry) => entry.idempotencyKey === message.idempotencyKey);
    const refusal = rules.refusedKeys[order];

    if (refusal !== undefined) {
      return { kind: 'refuse', code: refusal, data: {}, thenClose: false };
    }

    if (rules.unknownLost.includes(order)) {
      return {
        kind: 'refuse',
        code: 'outcome_unknown',
        data: { effectRef: `m-lost-${order}` },
        thenClose: false,
      };
    }

    if (held !== undefined && held.session !== message.session) {
      return { kind: 'refuse', code: 'idempotency_conflict', data: {}, thenClose: false };
    }

    const entry = held ?? { id: `m-${stored.length + 1}`, ...message };

    if (held === undefined) {
      stored.push(entry);
    }

    if (rules.unknownStored.includes(order)) {
      return {
        kind: 'refuse',
        code: 'outcome_unknown',
        data: { effectRef: entry.id },
        thenClose: false,
      };
    }

    if (rules.dropFirstReply.includes(order) && !dropped.has(message.idempotencyKey)) {
      dropped.add(message.idempotencyKey);

      return { kind: 'drop' };
    }

    return { kind: 'answer', body: rules.sendAnswer ?? { message: entry.id, status: 'queued' } };
  };

  const replyToMessageRead = (input: Readonly<Record<string, unknown>>): StubAtcReply => {
    if (rules.messageReadRefusal !== null) {
      return { kind: 'refuse', code: rules.messageReadRefusal, data: {}, thenClose: false };
    }

    const found = stored.find((entry) => entry.id === input['message']);

    return found === undefined
      ? { kind: 'refuse', code: 'bad_args', data: {}, thenClose: false }
      : { kind: 'answer', body: { id: found.id, session: found.session, text: found.text } };
  };

  const replyToSessionList = (): StubAtcReply => ({
    kind: 'answer',
    body: { sessions: rules.sessions.map((session) => session.descriptor) },
  });

  const replyToSessionGet = (input: Readonly<Record<string, unknown>>): StubAtcReply => {
    const found = rules.sessions.find((session) => session.descriptor.id === input['session']);

    return found === undefined
      ? { kind: 'refuse', code: 'bad_args', data: {}, thenClose: false }
      : {
          kind: 'answer',
          body: {
            session: found.descriptor,
            prompt: null,
            lastActivityAt: found.lastActivityAt,
            pending: null,
            result: null,
            sessionRecord: null,
            turn: null,
          },
        };
  };

  const replyToEventsRead = (input: Readonly<Record<string, unknown>>): StubAtcReply => {
    const found = rules.sessions.find((session) => session.descriptor.id === input['session']);

    return found === undefined
      ? { kind: 'refuse', code: 'bad_args', data: {}, thenClose: false }
      : { kind: 'answer', body: { events: found.events, cursor: 'c-1', more: false } };
  };

  const replyToHello = (input: Readonly<Record<string, unknown>>): StubAtcReply => {
    hellos.push(input);

    return input['major'] === rules.major
      ? {
          kind: 'answer',
          body: {
            daemon: 'stub-atc',
            daemonID: 'stub-daemon',
            limits: { maxLine: 1_048_576, maxChunk: 65_536 },
            idempotency: { completedRetentionMs: 3_600_000 },
            lastUsedAgent: 'claude',
            peerSession: null,
            features: [],
          },
        }
      : {
          kind: 'refuse',
          code: 'protocol_mismatch',
          data: { daemonMajor: rules.major, clientMajor: input['major'] },
          thenClose: true,
        };
  };

  const replyByPath: Readonly<
    Record<string, (input: Readonly<Record<string, unknown>>) => StubAtcReply>
  > = {
    '/session/message': replyToMessage,
    '/message/get': replyToMessageRead,
    '/session/list': replyToSessionList,
    '/session/get': replyToSessionGet,
    '/events/read': replyToEventsRead,
  };

  // a hello is recorded on its own, and every other request in the order it came
  const replyToRequest = (path: string, input: Readonly<Record<string, unknown>>): StubAtcReply => {
    if (path === '/daemon/hello') {
      return replyToHello(input);
    }

    requests.push({ path, input });

    const reply = replyByPath[path];

    return reply === undefined
      ? { kind: 'refuse', code: 'unknown_method', data: {}, thenClose: false }
      : reply(input);
  };

  const connections = new Set<Socket>();

  // a stub that cannot serve a request is a fault of the test, so stop rejects with it
  const failures: unknown[] = [];

  const background = createBackgroundWork({
    onError: (error) => {
      failures.push(error);
    },
  });

  const server = createServer((socket) => {
    const peer = new ServerPeer(async (message) => {
      const encoded = await encodePeerMessage(message);

      invariant(typeof encoded === 'string', 'the oRPC peer encodes each message as JSON text');

      if (!socket.destroyed) {
        socket.write(`${encoded}\n`);
      }
    });

    connections.add(socket);

    socket.on('close', () => {
      connections.delete(socket);
      background.run('close the peer', () => peer.close());
    });

    createInterface({ input: socket })
      .on('line', (line) => {
        if (socket.destroyed) {
          return;
        }

        const decoded = decodePeerMessage(line);

        // the daemon closes the connection on a frame it cannot decode, as an older client's hello is
        if (!decoded.matched || !isClientPeerSendMessage(decoded.message)) {
          socket.destroy();

          return;
        }

        const request = decoded.message;

        background.run('answer a request', () =>
          peer.message(request, async (lazy) => {
            const [pathname] = parseStandardUrl(lazy.url);

            const input = await readRequestInput(lazy);

            const reply = replyToRequest(pathname, input);

            return buildStubResponse(socket, reply);
          }),
        );
      })
      .on('error', () => {
        socket.destroy();
      });
  });

  // the name atc gives its client socket; atc.sock beside it is the socket its session hooks report on
  const socketPath = join(folder, 'atc-daemon.sock');

  server.listen(socketPath);

  await once(server, 'listening');

  return {
    socketPath,
    hellos,
    requests,
    stored,
    stop: async () => {
      // each socket's close handler starts work, so the owner stops after every handler has run
      const closed = [...connections].map((socket) => once(socket, 'close'));

      for (const socket of connections) {
        socket.destroy();
      }

      server.close();

      await Promise.all([once(server, 'close'), ...closed]);

      const drain = await background.stop(1000);

      const problems = [
        ...failures,
        ...drain.unfinished.map((label) => `unfinished work: ${label}`),
      ];

      if (problems.length > 0) {
        throw new AggregateError(problems, `stub atc failed: ${problems.join('; ')}`);
      }
    },
  };
}

const INPUT_SCHEMA = z.record(z.string(), z.unknown());

const SERIALIZER = new RPCSerializer();

async function readRequestInput(
  request: StandardLazyRequest,
): Promise<Readonly<Record<string, unknown>>> {
  const body = await request.resolveBody();

  return INPUT_SCHEMA.parse(SERIALIZER.deserialize(body));
}

// the status the stub gives every refusal; the client reads the code from the body
const REFUSAL_STATUS = 400;

// A dropped request gets no response: the stub closes the connection first, so the peer writes
// nothing of the empty response it gets back.
function buildStubResponse(socket: Socket, reply: StubAtcReply): Promise<StandardResponse> {
  return match(reply)
    .with({ kind: 'drop' }, () => {
      socket.destroy();

      return Promise.resolve({ status: 200, headers: {}, body: undefined });
    })
    .with({ kind: 'answer' }, (answer) =>
      Promise.resolve({ status: 200, headers: {}, body: SERIALIZER.serialize(answer.body) }),
    )
    .with({ kind: 'refuse' }, (refusal) => {
      const error = new ORPCError<string, unknown>(refusal.code, {
        message: `stub atc: ${refusal.code}`,
        data: refusal.data,
      });

      if (refusal.thenClose) {
        setImmediate(() => {
          socket.end();
        });
      }

      return Promise.resolve({
        status: REFUSAL_STATUS,
        headers: {},
        body: SERIALIZER.serialize(error.toJSON()),
      });
    })
    .exhaustive();
}
