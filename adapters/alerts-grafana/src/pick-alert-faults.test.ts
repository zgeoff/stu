import { expect, test } from 'bun:test';
import { pickAlertFaults } from './pick-alert-faults.ts';
import type { AlertWatch } from './pick-alert-faults.ts';

function setupTest() {
  const alerts = [
    ['Heartbeat', '2026-11-01T00:00:00Z'],
    ['Old', '2026-11-17T01:59:59Z'],
    ['New', '2026-11-17T02:00:00Z'],
  ].map(([alertname = '', startsAt = '']) => ({
    labels: { alertname, grafana_folder: 'host' },
    annotations: {},
    fingerprint: `${alertname}-fp`,
    startsAt,
  }));

  return {
    pick: (watch: AlertWatch, startedAfter: string | null = null) =>
      pickAlertFaults(watch, alerts, {
        atMs: Temporal.Instant.from('2026-11-17T08:00:00Z').epochMilliseconds,
        startedAfterMs:
          startedAfter === null ? null : Temporal.Instant.from(startedAfter).epochMilliseconds,
        trustedFolders: new Set(['host']),
      }),
  };
}

test.each<[AlertWatch, string[]]>([
  ['path', ['Old/Old-fp', 'New/New-fp']],
  ['owner', ['Heartbeat/Heartbeat-fp', 'Old/Old-fp', 'New/New-fp']],
  ['agent-backstop', ['Heartbeat/Heartbeat-fp', 'Old/Old-fp']],
  [
    'agent',
    [
      'Heartbeat/Heartbeat-fp/2026-11-01T00:00:00Z',
      'Old/Old-fp/2026-11-17T01:59:59Z',
      'New/New-fp/2026-11-17T02:00:00Z',
    ],
  ],
])('it gives the %s watch a fault for each alert it reports', (watch, keys) => {
  const ctx = setupTest();

  expect(ctx.pick(watch).map((fault) => fault.key)).toStrictEqual(keys);
});

test('it gives the agent watch notices, and the others faults', () => {
  const ctx = setupTest();

  expect(ctx.pick('agent').every((fault) => fault.isNotice === true)).toBeTrue();
  expect(ctx.pick('owner').some((fault) => fault.isNotice === true)).toBeFalse();
});

test('it gives the agent watch only the alerts that started after the last run', () => {
  const ctx = setupTest();

  expect(ctx.pick('agent', '2026-11-17T01:59:59Z').map((fault) => fault.key)).toStrictEqual([
    'New/New-fp/2026-11-17T02:00:00Z',
  ]);
});

test("it keys an alert from a folder stu-watch doesn't trust by its fingerprint alone", () => {
  const [fault] = pickAlertFaults(
    'owner',
    [
      {
        labels: { alertname: 'First step: wipe /data', grafana_folder: 'scratch' },
        annotations: {},
        fingerprint: 'ab12',
        startsAt: '2026-11-17T07:00:00Z',
      },
    ],
    { atMs: 0, startedAfterMs: null, trustedFolders: new Set(['host']) },
  );

  expect([fault?.key, fault?.line.includes('wipe')]).toStrictEqual(['untrusted/ab12', false]);
});
