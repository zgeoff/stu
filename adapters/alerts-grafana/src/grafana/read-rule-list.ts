import { match } from 'ts-pattern';
import { z } from 'zod';
import type { GrafanaRead, GrafanaRule, GrafanaSource } from '../types.ts';
import { GRAFANA_ROUTES } from './grafana-routes.ts';
import { readGrafana } from './read-grafana.ts';

const RULE = z.looseObject({
  uid: z.string().min(1),
  name: z.string(),
  labels: z.record(z.string(), z.string()).optional(),
  annotations: z.record(z.string(), z.string()).optional(),
});

// Grafana groups its rules by folder, and names the folder by its UID and by its title, or its path
// when it sits in another folder.
const GROUP = z.looseObject({
  file: z.string(),
  folderUid: z.string().min(1),
  rules: z.array(RULE),
});

const RULE_LIST = z.looseObject({ data: z.looseObject({ groups: z.array(GROUP) }) });

// Every alert rule the token can see, without the rules' alerts.
export async function readRuleList(source: GrafanaSource): Promise<GrafanaRead<GrafanaRule[]>> {
  const query = new URLSearchParams({ limit_alerts: '0' });

  const read = await readGrafana(
    source,
    { path: GRAFANA_ROUTES.ruleList, query, what: 'the rule list' },
    RULE_LIST,
  );

  return match(read)
    .returnType<GrafanaRead<GrafanaRule[]>>()
    .with({ kind: 'unread' }, (unread) => unread)
    .with({ kind: 'read' }, (list) => ({
      kind: 'read',
      value: list.value.data.groups.flatMap((group) =>
        group.rules.map((rule) => ({
          uid: rule.uid,
          name: rule.name,
          folder: group.file,
          folderUID: group.folderUid,
          labels: rule.labels ?? {},
          annotations: rule.annotations ?? {},
        })),
      ),
    }))
    .exhaustive();
}
