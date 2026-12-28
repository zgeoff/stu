import { expect, test } from 'bun:test';
import { buildMockGrafanaAlert } from './build-mock-grafana-alert.ts';

test('it builds a firing owner alert', () => {
  const alert = buildMockGrafanaAlert();

  expect(alert.labels).toStrictEqual({
    alertname: 'DiskFull',
    acts: 'owner',
    grafana_folder: 'host',
  });
});

test('it applies overrides on top of the defaults', () => {
  const alert = buildMockGrafanaAlert({ fingerprint: 'other' });

  expect(alert.fingerprint).toBe('other');
});
