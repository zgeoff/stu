import { match } from 'ts-pattern';
import { z } from 'zod';
import type { GrafanaRead, GrafanaSource, StateChange } from '../types.ts';
import { GRAFANA_ROUTES } from './grafana-routes.ts';
import { readGrafana } from './read-grafana.ts';

// Grafana's annotations backend keeps each alert state change as an annotation, tagged with the
// alert instance's labels.
const ANNOTATION = z.looseObject({
  id: z.number(),
  alertId: z.number(),
  alertUID: z.string().optional(),
  time: z.number(),
  newState: z.string(),
  prevState: z.string(),
  tags: z.array(z.string()).nullable(),
});

const ANNOTATIONS = z.array(ANNOTATION);

export interface StateWindow {
  readonly fromMs: number;
  readonly toMs: number;

  // the most changes to read; Grafana keeps the newest
  readonly limit: number;

  // the UID of the one rule to read the changes of; undefined: every rule's
  readonly ruleUID?: string | undefined;
}

// The state changes in the window, of one rule or of every rule.
export async function readStateChanges(
  source: GrafanaSource,
  window: StateWindow,
): Promise<GrafanaRead<StateChange[]>> {
  const query = new URLSearchParams({
    type: 'alert',
    from: String(window.fromMs),
    to: String(window.toMs),
    limit: String(window.limit),
    ...(window.ruleUID === undefined ? {} : { alertUID: window.ruleUID }),
  });

  const read = await readGrafana(
    source,
    { path: GRAFANA_ROUTES.stateHistory, query, what: 'the alert state history' },
    ANNOTATIONS,
  );

  return match(read)
    .returnType<GrafanaRead<StateChange[]>>()
    .with({ kind: 'unread' }, (unread) => unread)
    .with({ kind: 'read' }, (annotations) => ({
      kind: 'read',
      value: annotations.value.map((annotation) => ({
        id: annotation.id,
        alertID: annotation.alertId,
        alertUID: annotation.alertUID,
        timeMs: annotation.time,
        previous: annotation.prevState,
        current: annotation.newState,
        tags: annotation.tags ?? [],
      })),
    }))
    .exhaustive();
}
