import { expect, test } from 'bun:test';
import { WATCH_CONFIG_SCHEMA } from '@stu/model';
import { buildWatchConfig } from './build-watch-config.ts';

test('it builds a config with a tcp check on the probe port and alerts-grafana checks on the stand-in, sent to the session', () => {
  expect(buildWatchConfig('s1-pear', { probePort: 40_123, grafanaPort: 40_124 })).toStrictEqual({
    notify: { kind: 'atc', session: 's1-pear' },
    statePath: 'stu-watch.reported.json',
    checks: [
      { id: 'verify-port', kind: 'tcp', host: '127.0.0.1', port: 40_123 },
      {
        id: 'verify-grafana-owner',
        kind: 'alerts-grafana',
        grafanaURL: 'http://127.0.0.1:40124',
        token: 'verify-grafana-token',
        watch: 'owner',
        trustedFolders: ['folder-services', 'folder-alert-path'],
      },
      {
        id: 'verify-grafana-agent-backstop',
        kind: 'alerts-grafana',
        grafanaURL: 'http://127.0.0.1:40124',
        token: 'verify-grafana-token',
        watch: 'agent-backstop',
        trustedFolders: ['folder-services', 'folder-alert-path'],
      },
      {
        id: 'verify-grafana-heartbeat',
        kind: 'alerts-grafana',
        grafanaURL: 'http://127.0.0.1:40124',
        token: 'verify-grafana-token',
        watch: 'heartbeat',
        trustedFolders: ['folder-services', 'folder-alert-path'],
      },
    ],
  });
});

test('it builds a config the watcher accepts', () => {
  expect(
    WATCH_CONFIG_SCHEMA.safeParse(
      buildWatchConfig('s1-pear', { probePort: 40_123, grafanaPort: 40_124 }),
    ).success,
  ).toBeTrue();
});
