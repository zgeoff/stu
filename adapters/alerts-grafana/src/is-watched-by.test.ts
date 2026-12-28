import { expect, test } from 'bun:test';
import { isWatchedBy } from './is-watched-by.ts';
import type { AlertFacts, GrafanaWatch } from './types.ts';

test.each<[string, AlertFacts, GrafanaWatch[]]>([
  [
    'an owner alert',
    { labels: { alertname: 'DiskFull', acts: 'owner' }, folder: 'host' },
    ['owner', 'missed'],
  ],
  [
    'an alert-path alert',
    { labels: { alertname: 'BoxxyDown' }, folder: 'alert-path' },
    ['path', 'missed'],
  ],
  ['the heartbeat', { labels: { alertname: 'Heartbeat' }, folder: 'alert-path' }, ['heartbeat']],
  [
    'an agent alert in the alert path',
    { labels: { alertname: 'PodCrash', acts: 'agent' }, folder: 'alert-path' },
    ['path', 'agent-backstop', 'agent'],
  ],
  [
    'a heartbeat whose rule the rule list does not place',
    { labels: { alertname: 'Heartbeat', grafana_folder: 'alert-path' }, folder: null },
    [],
  ],
  [
    'an alert-path label on a rule from another folder',
    { labels: { alertname: 'BoxxyDown', grafana_folder: 'alert-path' }, folder: 'scratch' },
    [],
  ],
])('it gives %s to the watches that report it', (_name, facts, watches) => {
  const all: GrafanaWatch[] = ['path', 'owner', 'agent-backstop', 'agent', 'heartbeat', 'missed'];

  expect(all.filter((watch) => isWatchedBy(watch, facts))).toStrictEqual(watches);
});
