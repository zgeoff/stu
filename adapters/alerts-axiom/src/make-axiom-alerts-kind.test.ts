import { expect, test } from 'bun:test';
import { runWatch } from '@stu/faults';
import { buildStubNotifier } from '@stu/faults/test-utils/build-stub-notifier';
import type { FetchHTTP, Reported } from '@stu/model';
import { buildMockKindContext } from '@stu/model/test-utils/build-mock-kind-context';
import { buildStubFetch } from '@stu/model/test-utils/build-stub-fetch';
import { createFakeClock, runClockUntil } from '@zgeoff/testing/clock';
import { makeAxiomAlertsKind } from './make-axiom-alerts-kind.ts';

function setupTest() {
  const file: { state: Reported } = { state: { faults: {}, lastRun: {} } };
  const clock = { nowMs: 0 };
  const notifier = buildStubNotifier([{ kind: 'sent' }]);

  // the kind's sleeps, which move their own time from 0
  const timers = createFakeClock();
  const ports = { now: () => clock.nowMs, sleep: timers.sleep };

  return {
    clock,
    timers,
    notifier,
    readFaults: (fetch: FetchHTTP, params: Readonly<Record<string, unknown>>) =>
      makeAxiomAlertsKind({ fetch, clock: ports })(params, buildMockKindContext()),
    runAt: async (at: string, fetch: FetchHTTP) => {
      clock.nowMs = Temporal.Instant.from(at).epochMilliseconds;

      const result = await runWatch({
        checks: [
          {
            id: 'axiom',
            kind: 'alerts-axiom',
            everyMin: 5,
            apiURL: 'https://api.example.invalid',
            token: 'xaat-test-token',
          },
        ],
        isEveryCheckListed: true,
        kinds: {
          'alerts-axiom': makeAxiomAlertsKind({ fetch, clock: ports }),
        },
        state: file.state,
        at: Temporal.Instant.from(at),
        notifier,
        writeReported: () => Promise.resolve(),
      });

      file.state = result.state;
    },
  };
}

test('it sends stu one open while a monitor with no notifier fires and one recovery once it resolves', async () => {
  const ctx = setupTest();

  const axiom = buildStubFetch({
    '/v2/monitors': [
      Response.json([{ id: 'mon_a1', name: 'API errors', type: 'Threshold', notifierIds: [] }]),
      Response.json([{ id: 'mon_a1', name: 'API errors', type: 'Threshold', notifierIds: [] }]),
    ],
    '/v2/monitors/mon_a1/history': [
      Response.json([
        {
          checkId: 'mon_a1',
          kind: 'run',
          name: 'API errors',
          state: 'closed',
          timestamp: '2026-11-17T07:53:00Z',
          run: { runId: 'run_1', matchingValue: 2 },
        },
        {
          checkId: 'mon_a1',
          kind: 'run',
          name: 'API errors',
          state: 'open',
          timestamp: '2026-11-17T07:58:00Z',
          run: { runId: 'run_2', matchingValue: 60 },
        },
      ]),
      Response.json([
        {
          checkId: 'mon_a1',
          kind: 'run',
          name: 'API errors',
          state: 'open',
          timestamp: '2026-11-17T07:58:00Z',
          run: { runId: 'run_2', matchingValue: 60 },
        },
        {
          checkId: 'mon_a1',
          kind: 'run',
          name: 'API errors',
          state: 'closed',
          timestamp: '2026-11-17T08:03:00Z',
          run: { runId: 'run_3', matchingValue: 1 },
        },
      ]),
    ],
  });

  await ctx.runAt('2026-11-17T08:00:00Z', axiom.fetch);
  await ctx.runAt('2026-11-17T08:05:00Z', axiom.fetch);

  expect(ctx.notifier.sent.map((message) => message.text)).toStrictEqual([
    'FAULT axiom:mon_a1: Axiom monitor "API errors" is firing as of 2026-11-17T07:58:00Z',
    'RECOVERED axiom:mon_a1 (failing since 2026-11-17T08:00:00.000Z): Axiom monitor "API errors" is firing as of 2026-11-17T07:58:00Z',
  ]);
});

test('it asks for the runs of three intervals, an hour at least and three days without an interval, with the token', async () => {
  const ctx = setupTest();

  const axiom = buildStubFetch({
    '/v2/monitors': [
      Response.json([
        { id: 'mon_a1', name: 'API errors', type: 'Threshold', intervalMinutes: 5 },
        { id: 'mon_b2', name: 'Queue depth', type: 'Threshold', intervalMinutes: 60 },
        { id: 'mon_c3', name: 'Daily sync', type: 'AnomalyDetection' },
      ]),
    ],
    '/v2/monitors/mon_a1/history': [Response.json([])],
    '/v2/monitors/mon_b2/history': [Response.json([])],
    '/v2/monitors/mon_c3/history': [Response.json([])],
  });

  ctx.clock.nowMs = Temporal.Instant.from('2026-11-17T08:00:00Z').epochMilliseconds;

  await ctx.readFaults(axiom.fetch, {
    apiURL: 'https://api.example.invalid',
    token: 'xaat-test-token',
  });

  expect(
    axiom.requests.map((request) => [request.target, request.headers['authorization']]),
  ).toStrictEqual([
    ['/v2/monitors', 'Bearer xaat-test-token'],
    [
      '/v2/monitors/mon_a1/history?startTime=2026-11-17T07%3A00%3A00Z&endTime=2026-11-17T08%3A00%3A00Z&kind=run',
      'Bearer xaat-test-token',
    ],
    [
      '/v2/monitors/mon_b2/history?startTime=2026-11-17T05%3A00%3A00Z&endTime=2026-11-17T08%3A00%3A00Z&kind=run',
      'Bearer xaat-test-token',
    ],
    [
      '/v2/monitors/mon_c3/history?startTime=2026-11-14T08%3A00%3A00Z&endTime=2026-11-17T08%3A00%3A00Z&kind=run',
      'Bearer xaat-test-token',
    ],
  ]);
});

test('it asks for no history of a disabled, a MatchEvent or a NewValues monitor, and gives no fault for them', async () => {
  const ctx = setupTest();

  const axiom = buildStubFetch({
    '/v2/monitors': [
      Response.json([
        { id: 'mon_off', name: 'Off', type: 'Threshold', disabled: true },
        { id: 'mon_match', name: 'Each match', type: 'MatchEvent' },
        { id: 'mon_new', name: 'New hosts', type: 'NewValues' },
      ]),
    ],
  });

  const faults = await ctx.readFaults(axiom.fetch, {
    apiURL: 'https://api.example.invalid',
    token: 'xaat-test-token',
  });

  expect(faults).toStrictEqual([]);
  expect(axiom.requests.map((request) => request.target)).toStrictEqual(['/v2/monitors']);
});

test('it sends no recovery and says once that it cannot see a firing monitor that stops running', async () => {
  const ctx = setupTest();
  const monitor = { id: 'mon_a1', name: 'API errors', type: 'Threshold', notifierIds: ['ntf_1'] };

  const axiom = buildStubFetch({
    '/v2/monitors': [Response.json([monitor]), Response.json([monitor]), Response.json([monitor])],
    '/v2/monitors/mon_a1/history': [
      Response.json([
        { state: 'open', timestamp: '2026-11-17T07:58:00Z', run: { runId: 'run_1' } },
      ]),
      Response.json([]),
      Response.json([]),
    ],
  });

  await ctx.runAt('2026-11-17T08:00:00Z', axiom.fetch);
  await ctx.runAt('2026-11-17T08:05:00Z', axiom.fetch);
  await ctx.runAt('2026-11-17T08:10:00Z', axiom.fetch);

  expect(ctx.notifier.sent.map((message) => message.text)).toStrictEqual([
    'FAULT axiom:mon_a1: Axiom monitor "API errors" is firing as of 2026-11-17T07:58:00Z',
    'FAULT axiom:mon_a1:unseen: cannot see whether Axiom monitor "API errors" is firing: Axiom lists no recent run of it',
  ]);
});

test('it throws for a monitor type it does not know', async () => {
  const ctx = setupTest();

  const axiom = buildStubFetch({
    '/v2/monitors': [Response.json([{ id: 'mon_w', name: 'Hook', type: 'Webhook' }])],
  });

  const faults = ctx.readFaults(axiom.fetch, {
    apiURL: 'https://api.example.invalid',
    token: 'xaat-test-token',
  });

  await expect(faults).rejects.toThrowWithMessage(
    Error,
    'axiom gave an answer the kind cannot read for monitors',
  );
});

test('it sends no recovery and names only the status and monitor when one history call answers 502', async () => {
  const ctx = setupTest();

  const axiom = buildStubFetch({
    '/v2/monitors': [
      Response.json([{ id: 'mon_a1', name: 'API errors', type: 'Threshold' }]),
      Response.json([{ id: 'mon_a1', name: 'API errors', type: 'Threshold' }]),
    ],
    '/v2/monitors/mon_a1/history': [
      Response.json([
        { state: 'open', timestamp: '2026-11-17T07:58:00Z', run: { runId: 'run_1' } },
      ]),
      new Response('upstream at api.example.invalid failed', { status: 502 }),
    ],
  });

  await ctx.runAt('2026-11-17T08:00:00Z', axiom.fetch);
  await ctx.runAt('2026-11-17T08:05:00Z', axiom.fetch);

  expect(ctx.notifier.sent.map((message) => message.text)).toStrictEqual([
    'FAULT axiom:mon_a1: Axiom monitor "API errors" is firing as of 2026-11-17T07:58:00Z',
    'FAULT axiom: cannot run: axiom answered 502 for history of mon_a1',
  ]);
});

test('it throws without the url when Axiom gives no answer', async () => {
  const ctx = setupTest();
  const axiom = buildStubFetch({ '/v2/monitors': [new TypeError('fetch failed')] });

  const faults = ctx.readFaults(axiom.fetch, {
    apiURL: 'https://api.example.invalid',
    token: 'xaat-test-token',
  });

  await expect(faults).rejects.toThrowWithMessage(
    Error,
    /^axiom gave no answer for monitors \(\w+\)$/u,
  );
});

test('it reads ten histories that each wait until four are in flight, never more than four at once', async () => {
  const ctx = setupTest();
  const ids = Array.from({ length: 10 }, (_, index) => `mon_${String(index + 1).padStart(2, '0')}`);
  const fourInFlight = Promise.withResolvers<void>();
  const inFlight = { now: 0, most: 0 };

  const heldFetch: FetchHTTP = async (url) => {
    if (url.pathname === '/v2/monitors') {
      return Response.json(ids.map((id) => ({ id, name: `Errors ${id}`, type: 'Threshold' })));
    }

    inFlight.now += 1;
    inFlight.most = Math.max(inFlight.most, inFlight.now);

    if (inFlight.now === 4) {
      fourInFlight.resolve();
    }

    await fourInFlight.promise;

    inFlight.now -= 1;

    return Response.json([
      { state: 'open', timestamp: '2026-11-17T07:58:00Z', run: { runId: 'run_1' } },
    ]);
  };

  const faults = await ctx.readFaults(heldFetch, {
    apiURL: 'https://api.example.invalid',
    token: 'xaat-test-token',
  });

  expect(faults).toStrictEqual(
    ids.map((id) => ({
      key: id,
      line: `Axiom monitor "Errors ${id}" is firing as of 2026-11-17T07:58:00Z`,
    })),
  );

  expect(inFlight.most).toBe(4);
});

test('it throws naming a monitor at its 10-second limit when twenty histories hang', async () => {
  const ctx = setupTest();
  const ids = Array.from({ length: 20 }, (_, index) => `mon_${String(index + 1).padStart(2, '0')}`);

  const axiom = buildStubFetch({
    '/v2/monitors': [
      Response.json(ids.map((id) => ({ id, name: `Errors ${id}`, type: 'Threshold' }))),
    ],
    ...Object.fromEntries(ids.map((id) => [`/v2/monitors/${id}/history`, ['hang' as const]])),
  });

  const faults = ctx.readFaults(axiom.fetch, {
    apiURL: 'https://api.example.invalid',
    token: 'xaat-test-token',
  });

  const tracker = { isSettled: false };

  const trackWork = async () => {
    await Promise.allSettled([faults]);

    tracker.isSettled = true;
  };

  const tracked = trackWork();

  // lets the code start its requests, and so their sleeps, before the clock moves
  await new Promise((resolve) => {
    setImmediate(resolve);
  });

  await runClockUntil(ctx.timers, () => tracker.isSettled, { maxMs: 60_000 });
  await tracked;

  await faults.catch(() => {});

  await expect(faults).rejects.toThrowWithMessage(
    Error,
    'axiom gave no answer for history of mon_01 (TimeoutError)',
  );

  expect(ctx.timers.now()).toBe(10_000);
});

test('it throws naming a monitor at its 25-second deadline when each history answers in 9 seconds', async () => {
  const ctx = setupTest();
  const ids = Array.from({ length: 20 }, (_, index) => `mon_${String(index + 1).padStart(2, '0')}`);

  const slowFetch: FetchHTTP = async (url, init) => {
    if (url.pathname === '/v2/monitors') {
      return Response.json(ids.map((id) => ({ id, name: `Errors ${id}`, type: 'Threshold' })));
    }

    await ctx.timers.sleep(9000, init.signal ?? undefined);

    // a sleep resolves on abort, so the stub ends its request as fetch does
    init.signal?.throwIfAborted();

    return Response.json([]);
  };

  const faults = ctx.readFaults(slowFetch, {
    apiURL: 'https://api.example.invalid',
    token: 'xaat-test-token',
  });

  const tracker = { isSettled: false };

  const trackWork = async () => {
    await Promise.allSettled([faults]);

    tracker.isSettled = true;
  };

  const tracked = trackWork();

  // lets the code start its requests, and so their sleeps, before the clock moves
  await new Promise((resolve) => {
    setImmediate(resolve);
  });

  await runClockUntil(ctx.timers, () => tracker.isSettled, { maxMs: 60_000 });
  await tracked;

  await faults.catch(() => {});

  await expect(faults).rejects.toThrowWithMessage(
    Error,
    'axiom gave no answer for history of mon_09 (TimeoutError)',
  );

  expect(ctx.timers.now()).toBe(25_000);
});

test('it starts no history read after one fails', async () => {
  const ctx = setupTest();
  const ids = Array.from({ length: 6 }, (_, index) => `mon_${String(index + 1).padStart(2, '0')}`);
  const failed = Promise.withResolvers<void>();
  const asked: string[] = [];
  const inFlight = { count: 0 };

  const heldFetch: FetchHTTP = async (url) => {
    if (url.pathname === '/v2/monitors') {
      return Response.json(ids.map((id) => ({ id, name: `Errors ${id}`, type: 'Threshold' })));
    }

    asked.push(url.pathname);

    if (url.pathname === '/v2/monitors/mon_01/history') {
      return new Response(null, { status: 502 });
    }

    inFlight.count += 1;

    await failed.promise;

    inFlight.count -= 1;

    return Response.json([]);
  };

  const faults = ctx.readFaults(heldFetch, {
    apiURL: 'https://api.example.invalid',
    token: 'xaat-test-token',
  });

  await faults.catch(() => {
    failed.resolve();
  });

  // the released workers finish, and start any further reads, before the assertion
  await runClockUntil(ctx.timers, () => inFlight.count === 0, { maxMs: 60_000 });

  // a released worker starts its next read a tick after its last one ends
  await new Promise((resolve) => {
    setImmediate(resolve);
  });

  expect(asked).toStrictEqual([
    '/v2/monitors/mon_01/history',
    '/v2/monitors/mon_02/history',
    '/v2/monitors/mon_03/history',
    '/v2/monitors/mon_04/history',
  ]);
});

test('it throws that Axiom gave no answer when the monitor list body stalls past the 10-second limit', async () => {
  const ctx = setupTest();

  const faults = ctx.readFaults(
    (_url, init) => {
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => {
          controller.enqueue(new TextEncoder().encode('[{"id":'));

          init.signal?.addEventListener('abort', () => {
            controller.error(init.signal?.reason);
          });
        },
      });

      return Promise.resolve(new Response(body));
    },
    {
      apiURL: 'https://api.example.invalid',
      token: 'xaat-test-token',
    },
  );

  const tracker = { isSettled: false };

  const trackWork = async () => {
    await Promise.allSettled([faults]);

    tracker.isSettled = true;
  };

  const tracked = trackWork();

  await runClockUntil(ctx.timers, () => tracker.isSettled, { maxMs: 60_000 });
  await tracked;

  await faults.catch(() => {});

  await expect(faults).rejects.toThrowWithMessage(
    Error,
    'axiom gave no answer for monitors (TimeoutError)',
  );
});

test('it leaves no sleep running and no signal aborted once the monitors answer', async () => {
  const ctx = setupTest();
  const signals: (AbortSignal | null | undefined)[] = [];

  const axiom = buildStubFetch({
    '/v2/monitors': [Response.json([{ id: 'mon_a1', name: 'API errors', type: 'Threshold' }])],
    '/v2/monitors/mon_a1/history': [Response.json([])],
  });

  await ctx.readFaults(
    (url, init) => {
      signals.push(init.signal);

      return axiom.fetch(url, init);
    },
    { apiURL: 'https://api.example.invalid', token: 'xaat-test-token' },
  );

  expect(signals.map((signal) => signal?.aborted)).toStrictEqual([false, false]);
  expect(ctx.timers.countPending()).toBe(0);
});

test('it throws that Axiom gave no answer when the clock cannot time the request', async () => {
  const axiom = buildStubFetch({ '/v2/monitors': ['hang'] });

  const kind = makeAxiomAlertsKind({
    fetch: axiom.fetch,
    clock: { now: () => 0, sleep: () => Promise.reject(new RangeError('no timer left')) },
  });

  const faults = kind(
    { apiURL: 'https://api.example.invalid', token: 'xaat-test-token' },
    buildMockKindContext(),
  );

  await expect(faults).rejects.toThrowWithMessage(
    Error,
    'axiom gave no answer for monitors (RangeError)',
  );
});
