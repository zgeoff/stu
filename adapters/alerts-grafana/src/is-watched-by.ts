import { match } from 'ts-pattern';
import { z } from 'zod';
import type { AlertFacts, GrafanaWatch } from './types.ts';

// The watches of the alerts-grafana kind, from the stu watcher's table in the observability design.
export const GRAFANA_WATCH_SCHEMA = z.enum(
  ['path', 'owner', 'agent-backstop', 'heartbeat', 'missed'],
  {
    error: (issue) =>
      issue.input === 'agent'
        ? 'the agent watch is gone, because boxxy files each agent alert as an item; remove this check from the config'
        : undefined,
  },
);

// The watches that turn the alert list into faults, one per alert.
export const ALERT_WATCH_SCHEMA = GRAFANA_WATCH_SCHEMA.exclude(['heartbeat', 'missed']);

// Whether a watch reports an alert or a history episode. The live watches and the missed watch share
// these selectors, so the missed watch reports an episode only of an alert a live watch reports.
export function isWatchedBy(watch: GrafanaWatch, facts: AlertFacts): boolean {
  const isHeartbeat = facts.labels['alertname'] === 'Heartbeat' && facts.folder === 'alert-path';
  const isAgent = facts.labels['acts'] === 'agent';
  const isOwner = facts.labels['acts'] === 'owner';
  const isPath = facts.folder === 'alert-path';

  return (
    match(watch)
      .with('heartbeat', () => isHeartbeat)
      .with('path', () => isPath && !isHeartbeat)
      .with('owner', () => isOwner)
      .with('agent-backstop', () => isAgent)

      // the heartbeat fires always, so a gap in it is no episode, and boxxy files each agent alert as
      // an item when it starts
      .with('missed', () => !isHeartbeat && !isAgent && (isOwner || isPath))
      .exhaustive()
  );
}
