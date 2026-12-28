import { expect, test } from 'bun:test';
import { systemClock } from '@zgeoff/std';
import { STAND_IN_GRAFANA_TOKEN } from './build-stand-in-grafana.ts';
import { serveStandInGrafana } from './serve-stand-in-grafana.ts';
import type { ListenHTTP } from './types.ts';

function setupTest() {
  const bound: number[] = [];
  const stopped: number[] = [];
  const answers: ((request: Request) => Response | Promise<Response>)[] = [];

  const listen: ListenHTTP = (port, answer) => {
    bound.push(port);
    answers.push(answer);

    return {
      stop: () => {
        stopped.push(port);

        return Promise.resolve();
      },
    };
  };

  // a port another program holds
  const listenOnTakenPort: ListenHTTP = (port) => {
    bound.push(port);
    throw new Error('EADDRINUSE');
  };

  const clock = { ...systemClock, now: () => Date.parse('2026-11-17T08:00:00Z') };

  return { bound, stopped, answers, listen, listenOnTakenPort, clock };
}

test('it serves every pass on the port it is given, and stops that server', async () => {
  const ctx = setupTest();

  const first = await serveStandInGrafana(ctx.listen, ctx.clock, 'down', 40_124);

  await first.stop();

  const second = await serveStandInGrafana(ctx.listen, ctx.clock, 'clear', 40_124);

  await second.stop();

  expect([ctx.bound, ctx.stopped, first.port, second.port]).toStrictEqual([
    [40_124, 40_124],
    [40_124, 40_124],
    40_124,
    40_124,
  ]);
});

test("it answers with the pass's scenario", async () => {
  const ctx = setupTest();

  await serveStandInGrafana(ctx.listen, ctx.clock, 'down', 40_124);

  const answer = await ctx.answers[0]?.(
    new Request('http://127.0.0.1:40124/api/alertmanager/grafana/api/v2/alerts', {
      headers: { authorization: `Bearer ${STAND_IN_GRAFANA_TOKEN}` },
    }),
  );

  expect(answer?.status).toBe(503);
});

test('it names the port and the way out when the port is taken', async () => {
  const ctx = setupTest();
  const serving = serveStandInGrafana(ctx.listenOnTakenPort, ctx.clock, 'clear', 40_124);

  await expect(serving).rejects.toThrow(
    "the stand-in Grafana can't serve on the run's Grafana port 40124; run `up --restart` for a run with free ports",
  );
});
