import { match } from 'ts-pattern';
import type { AlertFacts, GrafanaWatch } from './types.ts';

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
      .with('agent-backstop', 'agent', () => isAgent)

      // the heartbeat fires always, so a gap in it is no episode, and the agent watch tells stu of an
      // agent alert as it starts
      .with('missed', () => !isHeartbeat && !isAgent && (isOwner || isPath))
      .exhaustive()
  );
}
