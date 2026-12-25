import { expect, test } from 'bun:test';
import { buildMockKindContext } from '@stu/model/test-utils/build-mock-kind-context';
import { createFakeClock } from '@zgeoff/testing/clock';
import { createSessionsAtc } from './create-sessions-atc.ts';
import { makeStuckSessionKind } from './make-stuck-session-kind.ts';
import { buildMockSessionDescriptor } from './test-utils/build-mock-session-descriptor.ts';
import { buildStubAtcReader } from './test-utils/build-stub-atc-reader.ts';

test('it sees one fault keyed by the session id for a working session idle past stuckMin', async () => {
  const nowMs = 1_794_900_000_000;
  const idle = buildMockSessionDescriptor({ id: 's1-k9q1r', name: 'build-lane' });
  const busy = buildMockSessionDescriptor({ id: 's2-m4x2p', name: 'busy' });

  const waiting = buildMockSessionDescriptor({
    id: 's3-p7t0w',
    name: 'waiting',
    state: 'blocked',
  });

  const reader = buildStubAtcReader(
    { sessions: [idle, busy, waiting] },
    {
      's1-k9q1r': { lastActivityAt: nowMs - 45 * 60_000 },
      's2-m4x2p': { lastActivityAt: nowMs - 5 * 60_000 },
      's3-p7t0w': { lastActivityAt: nowMs - 90 * 60_000 },
    },
    { 's2-m4x2p': { events: [{ at: nowMs - 5 * 60_000, kind: 'working' }] } },
  );

  const kind = makeStuckSessionKind(createSessionsAtc(reader), createFakeClock({ startMs: nowMs }));

  const faults = await kind({ stuckMin: 30 }, buildMockKindContext());

  expect(faults).toStrictEqual([
    {
      key: 's1-k9q1r',
      line: "session build-lane is working with no activity for 45 min. A message to it doesn't clear this, only its own work does",
    },
  ]);
});

test.each(['message-queued', 'message-delivered', 'notice-queued', 'notice-delivered'])(
  'it leaves a working session unseen when its newest activity is a %s event',
  async (kindOfEvent) => {
    const nowMs = 1_794_900_000_000;
    const hung = buildMockSessionDescriptor({ id: 's1-k9q1r', name: 'build-lane' });

    const reader = buildStubAtcReader(
      { sessions: [hung] },
      { 's1-k9q1r': { lastActivityAt: nowMs - 60_000 } },
      {
        's1-k9q1r': {
          events: [
            { at: nowMs - 45 * 60_000, kind: 'working' },
            { at: nowMs - 60_000, kind: kindOfEvent },
          ],
        },
      },
    );

    const kind = makeStuckSessionKind(
      createSessionsAtc(reader),
      createFakeClock({ startMs: nowMs }),
    );

    const faults = await kind({ stuckMin: 30 }, buildMockKindContext());

    expect(faults).toStrictEqual([{ key: 's1-k9q1r', isUnseen: true }]);
  },
);

test('it leaves a working session unseen when a message arrives after its activity was read', async () => {
  const nowMs = 1_794_900_000_000;
  const hung = buildMockSessionDescriptor({ id: 's1-k9q1r', name: 'build-lane' });

  const reader = buildStubAtcReader(
    { sessions: [hung] },
    { 's1-k9q1r': { lastActivityAt: nowMs - 60_000 } },
    { 's1-k9q1r': { events: [{ at: nowMs - 10, kind: 'message-queued' }] } },
  );

  const kind = makeStuckSessionKind(createSessionsAtc(reader), createFakeClock({ startMs: nowMs }));

  const faults = await kind({ stuckMin: 30 }, buildMockKindContext());

  expect(faults).toStrictEqual([{ key: 's1-k9q1r', isUnseen: true }]);
});

test('it sees no fault for a working session active after the last message to it', async () => {
  const nowMs = 1_794_900_000_000;
  const busy = buildMockSessionDescriptor({ id: 's1-k9q1r', name: 'build-lane' });

  const reader = buildStubAtcReader(
    { sessions: [busy] },
    { 's1-k9q1r': { lastActivityAt: nowMs - 30_000 } },
    { 's1-k9q1r': { events: [{ at: nowMs - 60_000, kind: 'message-delivered' }] } },
  );

  const kind = makeStuckSessionKind(createSessionsAtc(reader), createFakeClock({ startMs: nowMs }));

  const faults = await kind({ stuckMin: 30 }, buildMockKindContext());

  expect(faults).toStrictEqual([]);
});

test.each(['idle', 'blocked', 'done', 'error', 'exited'] as const)(
  'it sees no fault for a %s session with no activity',
  async (state) => {
    const nowMs = 1_794_900_000_000;
    const quiet = buildMockSessionDescriptor({ id: 's1-k9q1r', name: 'build-lane', state });

    const reader = buildStubAtcReader(
      { sessions: [quiet] },
      { 's1-k9q1r': { lastActivityAt: nowMs - 90 * 60_000 } },
    );

    const kind = makeStuckSessionKind(
      createSessionsAtc(reader),
      createFakeClock({ startMs: nowMs }),
    );

    const faults = await kind({ stuckMin: 30 }, buildMockKindContext());

    expect(faults).toStrictEqual([]);
  },
);

test('it throws on params without stuckMin', async () => {
  const kind = makeStuckSessionKind(
    createSessionsAtc(buildStubAtcReader({ sessions: [] }, {})),
    createFakeClock({ startMs: 1_794_900_000_000 }),
  );

  await expect(kind({}, buildMockKindContext())).rejects.toThrow();
});

test('it throws an unrecognized_keys issue that names an unknown param', async () => {
  const reader = buildStubAtcReader({ sessions: [] }, {});
  const kind = makeStuckSessionKind(createSessionsAtc(reader), createFakeClock({ startMs: 0 }));

  await expect(kind({ stuckMin: 30, idleMin: 60 }, buildMockKindContext())).rejects.toMatchObject({
    issues: [
      {
        code: 'unrecognized_keys',
        keys: ['idleMin'],
        message: 'Unrecognized key: "idleMin"',
      },
    ],
  });
});
