import type { StubGrafana } from '@stu/alerts-grafana/test-utils/answer-stub-grafana';
import { match } from 'ts-pattern';
import type { StandInGrafana } from './types.ts';

// The bearer token the watcher's config gives its alerts-grafana checks.
export const STAND_IN_GRAFANA_TOKEN = 'verify-grafana-token';
const SEVEN_HOURS_MS = 7 * 60 * 60_000;

// Builds what the stand-in Grafana holds for a scenario, with alerts that started a minute before
// nowMs, apart from the old agent alert, and a Heartbeat alert scraped at nowMs.
export function buildStandInGrafana(scenario: StandInGrafana, nowMs: number): StubGrafana {
  const startsAt = new Date(nowMs - 60_000).toISOString();

  const heartbeat = {
    labels: { alertname: 'Heartbeat', grafana_folder: 'alert-path' },
    annotations: { scrapedAt: String(Math.floor(nowMs / 1000)) },
    fingerprint: 'a1b2c3d4e5f60718',
    startsAt,
  };

  const owner = {
    labels: { alertname: 'VerifyDiskFull', acts: 'owner', grafana_folder: 'services' },
    annotations: { summary: 'the verify disk is 95% full' },
    fingerprint: '0f1e2d3c4b5a6978',
    startsAt,
  };

  return match(scenario)
    .with('firing', () => withAlerts([heartbeat, owner]))
    .with('agent-new', () => withAlerts([heartbeat, buildAgent(startsAt)]))
    .with('agent-old', () =>
      withAlerts([heartbeat, buildAgent(new Date(nowMs - SEVEN_HOURS_MS).toISOString())]),
    )
    .with('clear', () => withAlerts([heartbeat]))
    .with('down', () => ({
      token: STAND_IN_GRAFANA_TOKEN,
      outage: 'down' as const,
      alerts: [],
      changes: [],
      rules: 'from-alerts' as const,
    }))
    .exhaustive();
}

function withAlerts(alerts: StubGrafana['alerts']): StubGrafana {
  return {
    token: STAND_IN_GRAFANA_TOKEN,
    outage: 'none',
    alerts,
    changes: [],
    rules: 'from-alerts',
  };
}

// The agent-backstop check tells stu of an agent alert once it has fired for over six hours.
function buildAgent(startsAt: string): StubGrafana['alerts'][number] {
  return {
    labels: { alertname: 'VerifyCronJobStale', acts: 'agent', grafana_folder: 'services' },
    annotations: { summary: 'the verify cron job has not run for a day' },
    fingerprint: '7a6b5c4d3e2f1009',
    startsAt,
  };
}
