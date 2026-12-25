import type { Fault } from '@stu/model';
import { match } from 'ts-pattern';
import { formatAlertLine } from './format-alert-line.ts';
import type { GrafanaAlert } from './types.ts';

// The watches that turn the alert list into faults, one per alert.
export type AlertWatch = 'path' | 'owner' | 'agent-backstop' | 'agent';

// An agent alert this old has outlived the boxxy item that should have fixed it.
const BACKSTOP_AFTER_MS = 6 * 60 * 60_000;

export interface AlertTimes {
  readonly atMs: number;

  // the agent watch reports only alerts that started after this; null: every alert, on a first run
  readonly startedAfterMs: number | null;

  // the folders whose alerts stu hears in full
  readonly trustedFolders: ReadonlySet<string>;
}

export function pickAlertFaults(
  watch: AlertWatch,
  alerts: readonly GrafanaAlert[],
  times: AlertTimes,
): Fault[] {
  return match(watch)
    .with('path', 'owner', () =>
      alerts
        .filter((alert) => watch === 'owner' || alert.labels['alertname'] !== 'Heartbeat')
        .map((alert) => ({
          key: formatInstanceKey(alert),
          line: formatAlertLine(
            alert,
            times.trustedFolders,
            `${getAlertName(alert)} has fired since ${alert.startsAt}`,
          ),
        })),
    )
    .with('agent-backstop', () =>
      alerts
        .filter((alert) => times.atMs - toStartMs(alert) > BACKSTOP_AFTER_MS)
        .map((alert) => ({
          key: formatInstanceKey(alert),
          line: formatAlertLine(
            alert,
            times.trustedFolders,
            `${getAlertName(alert)} has fired for over 6 hours, since ${alert.startsAt}, and no agent has cleared it`,
          ),
        })),
    )
    .with('agent', () =>
      alerts
        .filter((alert) => times.startedAfterMs === null || toStartMs(alert) > times.startedAfterMs)
        .map((alert) => ({
          key: `${formatInstanceKey(alert)}/${alert.startsAt}`,
          line: formatAlertLine(
            alert,
            times.trustedFolders,
            `${getAlertName(alert)} started firing at ${alert.startsAt}`,
          ),
          isNotice: true as const,
        })),
    )
    .exhaustive();
}

// Grafana's fingerprint names the instance, so two instances of one rule are two faults.
function formatInstanceKey(alert: GrafanaAlert): string {
  return `${getAlertName(alert)}/${alert.fingerprint}`;
}

function getAlertName(alert: GrafanaAlert): string {
  return alert.labels['alertname'] ?? 'an alert with no alertname';
}

function toStartMs(alert: GrafanaAlert): number {
  return Temporal.Instant.from(alert.startsAt).epochMilliseconds;
}
