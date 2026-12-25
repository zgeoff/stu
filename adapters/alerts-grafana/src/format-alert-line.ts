import type { GrafanaAlert } from './types.ts';

// The annotations each rule carries, in the order a reader needs them.
const DETAILS: readonly (readonly [string, string])[] = [
  ['impact', "What's wrong"],
  ['firstStep', 'First step'],
  ['clears', 'Clears when'],
  ['ownerIf', 'Needs the owner only if'],
  ['dashboard', 'Dashboard'],
  ['runbook', 'Runbook'],
];

// Labels that say nothing the line doesn't: the alert's name, and Grafana's own.
const PLAIN_LABELS = new Set(['alertname']);

// One line that tells stu enough to act without opening Grafana. The label values are quoted, so
// none can pass for the line's own text.
export function formatAlertLine(alert: GrafanaAlert, lead: string): string {
  const details = DETAILS.flatMap(([annotation, name]) => {
    const text = alert.annotations[annotation];

    return text === undefined || text === '' ? [] : [`${name}: ${text}`];
  });

  const labels = Object.entries(alert.labels)
    .filter(([name]) => !name.startsWith('__') && !PLAIN_LABELS.has(name))
    .toSorted(([left], [right]) => (left < right ? -1 : 1))
    .map(([name, value]) => `${name}=${JSON.stringify(value)}`);

  const summary = alert.annotations['summary'] ?? 'no summary';

  return [
    `${lead}: ${summary}`,
    ...details,
    ...(labels.length === 0 ? [] : [`Labels: ${labels.join(',')}`]),
    ...(alert.generatorURL === undefined ? [] : [`Rule: ${alert.generatorURL}`]),
  ].join(' · ');
}
