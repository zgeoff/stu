import type { Fault, UnseenFault } from '@stu/model';
import { match } from 'ts-pattern';
import { GRAFANA_DOWN_KEY } from './constants.ts';
import type { GrafanaAlert, GrafanaRead } from './types.ts';

// The heartbeat check reports what stops every other check reading Grafana, under `grafana`, and a
// heartbeat that is missing or stale, under `heartbeat`.
export function pickHeartbeatFaults(
  read: GrafanaRead<readonly GrafanaAlert[]>,
  atMs: number,
): (Fault | UnseenFault)[] {
  return match(read)
    .returnType<(Fault | UnseenFault)[]>()
    .with({ kind: 'unread' }, (unread) => [
      { key: GRAFANA_DOWN_KEY, line: `${unread.reason}, so no check can read Grafana's alerts` },
      { key: 'heartbeat', isUnseen: true },
    ])
    .with({ kind: 'read' }, (alerts) => pickHeartbeatAge(alerts.value, atMs))
    .exhaustive();
}

// Grafana evaluates each rule every minute, so a heartbeat this old means that evaluation stalled or
// the scrape it reads went stale.
const STALE_AFTER_MS = 5 * 60_000;

function pickHeartbeatAge(alerts: readonly GrafanaAlert[], atMs: number): Fault[] {
  const scrapedAtMs = alerts.map((alert) => Number(alert.annotations['scrapedAt']) * 1000);

  if (scrapedAtMs.length === 0) {
    return [
      {
        key: 'heartbeat',
        line: "Grafana's alert list holds no firing Heartbeat alert, so Grafana may have stopped evaluating its rules",
      },
    ];
  }

  const newestMs = Math.max(...scrapedAtMs);

  if (!Number.isFinite(newestMs)) {
    return [
      {
        key: 'heartbeat',
        line: "the Heartbeat alert's scrapedAt annotation holds no time, so its age can't be checked",
      },
    ];
  }

  const ageMs = atMs - newestMs;

  if (ageMs <= STALE_AFTER_MS) {
    return [];
  }

  return [
    {
      key: 'heartbeat',
      line: `the Heartbeat alert's newest node-exporter sample is ${Math.floor(ageMs / 60_000)} minutes old (scrapedAt ${Temporal.Instant.fromEpochMilliseconds(newestMs).toString()}), so Grafana's evaluation or its Prometheus scrape has stalled`,
    },
  ];
}
