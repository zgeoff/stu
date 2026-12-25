import { z } from 'zod';
import { readGrafana } from './read-grafana.ts';
import type { GrafanaAlert, GrafanaRead, GrafanaSource } from './types.ts';

const ALERT = z.looseObject({
  labels: z.record(z.string(), z.string()),
  annotations: z.record(z.string(), z.string()),
  fingerprint: z.string().min(1),
  startsAt: z.iso.datetime({ offset: true }),
  generatorURL: z.string().optional(),
});

const ALERT_LIST = z.array(ALERT);

// The firing alerts that match every matcher, such as acts="owner", leaving out the silenced and the
// inhibited.
export function readAlertList(
  source: GrafanaSource,
  matchers: readonly string[],
): Promise<GrafanaRead<GrafanaAlert[]>> {
  const query = new URLSearchParams({ active: 'true', silenced: 'false', inhibited: 'false' });

  for (const matcher of matchers) {
    query.append('filter', matcher);
  }

  return readGrafana(
    source,
    { path: '/api/alertmanager/grafana/api/v2/alerts', query, what: 'the alert list' },
    ALERT_LIST,
  );
}
