import type { BookedRule, GrafanaAlert } from './types.ts';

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

// One line that tells stu enough to act without opening Grafana. The guidance is as the rule's
// author wrote it, since what a rule measures may set a value Grafana fills in; the rendered summary
// and the label values are quoted, so none can pass for the line's own text.
export function formatAlertLine(
  alert: GrafanaAlert,
  rule: BookedRule | undefined,
  trustedFolders: ReadonlySet<string>,
  lead: string,
): string {
  if (!isTrustedRule(rule, trustedFolders)) {
    return formatUntrustedLine(lead);
  }

  const details = DETAILS.flatMap(([annotation, name]) => {
    const text = rule.annotations[annotation];

    return text === undefined || text === '' ? [] : [`${name}: ${text}`];
  });

  const labels = Object.entries(alert.labels)
    .filter(([name]) => !name.startsWith('__') && !PLAIN_LABELS.has(name))
    .toSorted(([left], [right]) => (left < right ? -1 : 1))
    .map(([name, value]) => `${name}=${JSON.stringify(value)}`);

  const summary = alert.annotations['summary'];

  return [
    lead,
    `Summary: ${summary === undefined || summary === '' ? 'none' : JSON.stringify(summary)}`,
    ...details,
    ...(labels.length === 0 ? [] : [`Labels: ${labels.join(',')}`]),
    ...(alert.generatorURL === undefined ? [] : [`Rule: ${alert.generatorURL}`]),
  ].join(' · ');
}

// Grafana's rule list places the rule in a folder, by UID, that stu-watch trusts. A folder's title
// can't say, because another folder can take the title of a trusted one that holds no rule.
export function isTrustedRule(
  rule: BookedRule | undefined,
  trustedFolderUIDs: ReadonlySet<string>,
): rule is BookedRule {
  return rule !== undefined && trustedFolderUIDs.has(rule.folderUID);
}

// Whoever can edit a folder wrote the rule's name and text, and whoever made it wrote its title.
export function formatUntrustedLine(lead: string): string {
  return `${lead}, from a Grafana folder that stu-watch doesn't trust, so this line leaves out the rule's name, folder and text; read the alert in Grafana`;
}
