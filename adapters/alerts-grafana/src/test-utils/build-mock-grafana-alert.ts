import type { StubGrafanaAlert } from './answer-stub-grafana.ts';

export function buildMockGrafanaAlert(overrides: Partial<StubGrafanaAlert> = {}): StubGrafanaAlert {
  return {
    labels: { alertname: 'DiskFull', acts: 'owner', grafana_folder: 'host' },
    annotations: {
      summary: '/data is 97% full',
      impact: 'Writes to /data fail once it fills.',
      firstStep: 'Delete old snapshots on /data.',
    },
    fingerprint: '6f2c0a1b2c3d4e5f',
    startsAt: '2026-11-17T07:50:00.000Z',
    generatorURL: 'http://grafana.example.invalid/alerting/grafana/disk-full/view',
    ...overrides,
  };
}
