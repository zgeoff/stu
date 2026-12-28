import type { StubGrafana } from '@stu/alerts-grafana/test-utils/answer-stub-grafana';
import { match } from 'ts-pattern';
import type { StandInGrafana } from './types.ts';

// The bearer token the watcher's config gives its alerts-grafana checks.
export const STAND_IN_GRAFANA_TOKEN = 'verify-grafana-token';

// Builds what the stand-in Grafana holds for a scenario, with alerts that started a minute before
// nowMs and a Heartbeat alert scraped at nowMs.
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
    .with('firing', () => ({
      token: STAND_IN_GRAFANA_TOKEN,
      outage: 'none' as const,
      alerts: [heartbeat, owner],
      changes: [],
      rules: 'from-alerts' as const,
    }))
    .with('clear', () => ({
      token: STAND_IN_GRAFANA_TOKEN,
      outage: 'none' as const,
      alerts: [heartbeat],
      changes: [],
      rules: 'from-alerts' as const,
    }))
    .with('down', () => ({
      token: STAND_IN_GRAFANA_TOKEN,
      outage: 'down' as const,
      alerts: [],
      changes: [],
      rules: 'from-alerts' as const,
    }))
    .exhaustive();
}
