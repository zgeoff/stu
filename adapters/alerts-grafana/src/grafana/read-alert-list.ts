import { z } from 'zod';
import type { GrafanaAlert, GrafanaRead, GrafanaSource } from '../types.ts';
import { GRAFANA_ROUTES } from './grafana-routes.ts';
import { readGrafana } from './read-grafana.ts';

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
    { path: GRAFANA_ROUTES.alertList, query, what: 'the alert list' },
    ALERT_LIST,
  );
}
