import { createHash } from 'node:crypto';
import type { GrafanaSource } from './types.ts';

// The checks that share one read of the alert list, by Grafana's URL and the token, share this key,
// so a heartbeat fault from one source never stands for a failed read of another. The token is
// hashed, so no key holds it.
export function formatGrafanaDownKey(source: Pick<GrafanaSource, 'base' | 'token'>): string {
  const sourceHash = createHash('sha256')
    .update(`${source.base}\n${source.token}`)
    .digest('hex')
    .slice(0, 12);

  return `grafana/${sourceHash}`;
}
