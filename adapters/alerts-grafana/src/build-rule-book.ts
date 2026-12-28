import type { GrafanaRule, RuleBook } from './types.ts';

// Grafana's rules by UID. The watches select alert-path alerts by folder title, so a title or path
// that two folders share places neither folder's rules there.
export function buildRuleBook(rules: readonly GrafanaRule[]): RuleBook {
  const folderUIDs = Map.groupBy(rules, (rule) => rule.folder);

  return new Map(
    rules.map((rule) => {
      const uids = new Set((folderUIDs.get(rule.folder) ?? []).map((held) => held.folderUID));

      return [
        rule.uid,
        {
          name: rule.name,
          folder: uids.size === 1 ? rule.folder : null,
          folderUID: rule.folderUID,
          labels: rule.labels,
          annotations: rule.annotations,
        },
      ] as const;
    }),
  );
}
