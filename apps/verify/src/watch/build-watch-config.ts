import type { WatchConfig } from '@stu/model';
import { STAND_IN_GRAFANA_TOKEN } from './build-stand-in-grafana.ts';

// The watcher reads statePath relative to its config, which run-watch writes in the run's folder.
export const REPORTED_FILE = 'stu-watch.reported.json';

// The ports run-watch probes and serves the stand-in Grafana on.
export interface WatchPorts {
  readonly probePort: number;
  readonly grafanaPort: number;
}

export function buildWatchConfig(session: string, ports: WatchPorts): WatchConfig {
  const grafanaURL = `http://127.0.0.1:${String(ports.grafanaPort)}`;

  return {
    notify: { kind: 'atc', session },
    statePath: REPORTED_FILE,
    checks: [
      {
        id: 'verify-port',
        kind: 'tcp',
        host: '127.0.0.1',
        port: ports.probePort,
      },
      ...(['owner', 'agent-backstop', 'heartbeat'] as const).map((watch) => ({
        id: `verify-grafana-${watch}`,
        kind: 'alerts-grafana',
        grafanaURL,
        token: STAND_IN_GRAFANA_TOKEN,
        watch,
        trustedFolders: ['folder-services', 'folder-alert-path'],
      })),
    ],
  };
}
