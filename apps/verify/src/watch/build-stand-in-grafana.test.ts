import { expect, test } from 'bun:test';
import { buildStandInGrafana } from './build-stand-in-grafana.ts';

function setupTest() {
  return { nowMs: Date.parse('2026-11-17T08:00:00Z') };
}

test.each([
  ['firing', 'none', ['Heartbeat', 'VerifyDiskFull']],
  ['agent-new', 'none', ['Heartbeat', 'VerifyCronJobStale']],
  ['agent-old', 'none', ['Heartbeat', 'VerifyCronJobStale']],
  ['clear', 'none', ['Heartbeat']],
  ['down', 'down', []],
] as const)('it gives a %s Grafana the outage %s and the alerts %j', (scenario, outage, names) => {
  const ctx = setupTest();
  const grafana = buildStandInGrafana(scenario, ctx.nowMs);

  expect([grafana.outage, grafana.alerts.map((alert) => alert.labels['alertname'])]).toStrictEqual([
    outage,
    [...names],
  ]);
});

test("it gives the Heartbeat alert a scrapedAt of the pass's time, in epoch seconds", () => {
  const ctx = setupTest();
  const grafana = buildStandInGrafana('clear', ctx.nowMs);

  expect(grafana.alerts[0]?.annotations['scrapedAt']).toBe(String(ctx.nowMs / 1000));
});

test.each([
  ['agent-new', '2026-11-17T07:59:00.000Z'],
  ['agent-old', '2026-11-17T01:00:00.000Z'],
] as const)('it starts the %s agent alert at %s', (scenario, startsAt) => {
  const ctx = setupTest();
  const grafana = buildStandInGrafana(scenario, ctx.nowMs);

  expect(grafana.alerts[1]?.startsAt).toBe(startsAt);
});
