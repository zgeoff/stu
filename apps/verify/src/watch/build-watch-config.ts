import type { WatchConfig } from '@stu/model';

// The watcher reads statePath relative to its config, which run-watch writes in the run's folder.
export const REPORTED_FILE = 'stu-watch.reported.json';

export function buildWatchConfig(session: string, probePort: number): WatchConfig {
  return {
    notify: { kind: 'atc', session },
    statePath: REPORTED_FILE,
    checks: [{ id: 'verify-port', kind: 'tcp', host: '127.0.0.1', port: probePort }],
  };
}
