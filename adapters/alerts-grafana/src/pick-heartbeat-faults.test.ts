import { expect, test } from 'bun:test';
import { pickHeartbeatFaults } from './pick-heartbeat-faults.ts';

function setupTest() {
  const atMs = Temporal.Instant.from('2026-11-17T08:00:00Z').epochMilliseconds;

  return {
    atMs,
    buildHeartbeats: (scrapedAt: readonly string[]) =>
      scrapedAt.map((time) => ({
        labels: { alertname: 'Heartbeat', grafana_folder: 'alert-path' },
        annotations: { scrapedAt: time },
        fingerprint: 'hb00000000000000',
        startsAt: '2026-11-01T00:00:00Z',
      })),
  };
}

// scrapedAt is in epoch seconds; the run is at 1794902400
test.each<[string, string[], string[]]>([
  ['a heartbeat scraped a minute ago', ['1794902340'], []],
  ['a heartbeat scraped 5 minutes ago', ['1794902100'], []],
  ['a heartbeat scraped 5 minutes and a second ago', ['1794902099'], ['heartbeat']],
  ['a stale heartbeat, then a fresh one', ['1794902040', '1794902340'], []],
  ['a fresh heartbeat, then a stale one', ['1794902340', '1794902040'], []],
  ['two stale heartbeats', ['1794902040', '1794902099'], ['heartbeat']],
  ['no heartbeat', [], ['heartbeat']],
  ['a heartbeat whose scrapedAt holds no time', ['<no value>'], ['heartbeat']],
  ['a heartbeat whose scrapedAt is Infinity', ['Infinity'], ['heartbeat']],
])('it gives the faults of %s', (_name, scrapedAt, keys) => {
  const ctx = setupTest();

  const faults = pickHeartbeatFaults(
    { kind: 'read', value: ctx.buildHeartbeats(scrapedAt) },
    ctx.atMs,
    'grafana/test-source',
  );

  expect(faults.map((fault) => fault.key)).toStrictEqual(keys);
});

test("it reports an unread alert list under the source's down key, and marks the heartbeat unseen", () => {
  const ctx = setupTest();

  const faults = pickHeartbeatFaults(
    {
      kind: 'unread',
      reason: 'Grafana gave no answer for the alert list (TimeoutError)',
    },
    ctx.atMs,
    'grafana/test-source',
  );

  expect(faults).toStrictEqual([
    {
      key: 'grafana/test-source',
      line: "Grafana gave no answer for the alert list (TimeoutError), so no check can read Grafana's alerts",
    },
    { key: 'heartbeat', isUnseen: true },
  ]);
});
