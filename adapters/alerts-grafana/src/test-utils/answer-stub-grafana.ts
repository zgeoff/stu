import { GRAFANA_ROUTES } from '../grafana/grafana-routes.ts';

export interface StubGrafanaAlert {
  readonly labels: Readonly<Record<string, string>>;
  readonly annotations: Readonly<Record<string, string>>;
  readonly fingerprint: string;
  readonly startsAt: string;
  readonly generatorURL?: string;
}

export interface StubStateChange {
  readonly id: number;
  readonly alertId: number;

  // the rule's UID; the stub gives rule-<alertname> when it's left out
  readonly alertUID?: string;
  readonly time: number;
  readonly prevState: string;
  readonly newState: string;
  readonly tags: readonly string[];
}

export interface StubGrafanaRule {
  readonly uid: string;
  readonly name: string;

  // the folder's title, or its path when it sits in another folder
  readonly folder: string;
  readonly folderUid: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly annotations: Readonly<Record<string, string>>;
}

// down: every request gets a 503, as from a proxy in front of a dead Grafana. history-down and
// alerts-down: only that read gets a 503. garbled: every request gets a 200 with an HTML page, as
// from a login page in front of Grafana.
export type StubGrafanaOutage = 'none' | 'down' | 'history-down' | 'alerts-down' | 'garbled';

// What a stub Grafana holds: the alerts its alert list gives, the rules its rule list gives and the
// alert state changes its annotations give, in the shapes Grafana 13 answers with.
export interface StubGrafana {
  // the bearer token it takes; any other authorization gets a 401
  token: string;
  outage: StubGrafanaOutage;
  alerts: StubGrafanaAlert[];
  changes: StubStateChange[];

  // from-alerts: one rule for each rule UID the alerts and the changes name, in the folder their
  // grafana_folder label names, with folder-<title> for its UID
  rules: 'from-alerts' | StubGrafanaRule[];
}

// Answers Grafana's alert list, its rule list, and its alert annotations, filtered by time and rule
// and limited, newest first, as Grafana does.
export function answerStubGrafana(grafana: StubGrafana, request: Request): Response {
  if (request.headers.get('authorization') !== `Bearer ${grafana.token}`) {
    return new Response(null, { status: 401 });
  }

  const url = new URL(request.url);

  if (grafana.outage === 'down') {
    return new Response('no healthy upstream', {
      headers: { 'content-type': 'text/plain' },
      status: 503,
    });
  }

  if (grafana.outage === 'garbled') {
    return new Response('<html>sign in</html>', { headers: { 'content-type': 'text/html' } });
  }

  if (url.pathname === GRAFANA_ROUTES.alertList) {
    return grafana.outage === 'alerts-down'
      ? new Response('no healthy upstream', {
          headers: { 'content-type': 'text/plain' },
          status: 503,
        })
      : answerAlertList(grafana);
  }

  if (url.pathname === GRAFANA_ROUTES.ruleList) {
    return answerRuleList(grafana);
  }

  if (url.pathname === GRAFANA_ROUTES.stateHistory) {
    return grafana.outage === 'history-down'
      ? new Response('no healthy upstream', {
          headers: { 'content-type': 'text/plain' },
          status: 503,
        })
      : answerStateHistory(grafana, url);
  }

  return new Response(null, { status: 404 });
}

function answerAlertList(grafana: StubGrafana): Response {
  return Response.json(
    grafana.alerts.map((alert) =>
      Object.assign(structuredClone(alert), {
        labels: { __alert_rule_uid__: toAlertRuleUID(alert), ...alert.labels },
        endsAt: alert.startsAt,
        receivers: [{ name: 'alert-nowhere' }],
        status: { inhibitedBy: [], silencedBy: [], state: 'active' },
        updatedAt: alert.startsAt,
      }),
    ),
  );
}

function toAlertRuleUID(alert: StubGrafanaAlert): string {
  return alert.labels['__alert_rule_uid__'] ?? `rule-${alert.labels['alertname'] ?? ''}`;
}

function answerRuleList(grafana: StubGrafana): Response {
  const rules = grafana.rules === 'from-alerts' ? deriveRules(grafana) : grafana.rules;
  const groups = Map.groupBy(rules, (rule) => `${rule.folderUid}\n${rule.folder}`);

  return Response.json({
    status: 'success',
    data: {
      groups: [...groups.values()].map((groupRules) => ({
        name: 'rules',
        file: groupRules[0]?.folder ?? '',
        folderUid: groupRules[0]?.folderUid ?? '',
        rules: groupRules.map((rule) => ({
          uid: rule.uid,
          name: rule.name,
          folderUid: rule.folderUid,
          labels: rule.labels,
          annotations: rule.annotations,
          type: 'alerting',
          health: 'ok',
          state: 'inactive',
        })),
      })),
    },
  });
}

function deriveRules(grafana: StubGrafana): StubGrafanaRule[] {
  const derived = [
    ...grafana.alerts.map((alert) =>
      buildRule(toAlertRuleUID(alert), alert.labels, alert.annotations),
    ),
    ...grafana.changes.map((change) =>
      buildRule(toChangeRuleUID(change), Object.fromEntries(change.tags.map(splitTag)), {}),
    ),
  ];

  return [...new Map(derived.map((rule) => [rule.uid, rule])).values()];
}

function buildRule(
  uid: string,
  labels: Readonly<Record<string, string>>,
  annotations: Readonly<Record<string, string>>,
): StubGrafanaRule {
  const folder = labels['grafana_folder'] ?? 'General';

  return {
    uid,
    name: labels['alertname'] ?? '',
    folder,
    folderUid: `folder-${folder}`,
    labels: Object.fromEntries(
      Object.entries(labels).filter(
        ([name]) => !name.startsWith('__') && name !== 'alertname' && name !== 'grafana_folder',
      ),
    ),
    annotations,
  };
}

function toChangeRuleUID(change: StubStateChange): string {
  return change.alertUID ?? `rule-${getTag(change.tags, 'alertname')}`;
}

function getTag(tags: readonly string[], name: string): string {
  return tags.find((tag) => tag.startsWith(`${name}:`))?.slice(name.length + 1) ?? '';
}

function splitTag(tag: string): [string, string] {
  const at = tag.indexOf(':');

  return [tag.slice(0, at), tag.slice(at + 1)];
}

function answerStateHistory(grafana: StubGrafana, url: URL): Response {
  const fromMs = Number(url.searchParams.get('from') ?? 0);
  const toMs = Number(url.searchParams.get('to') ?? Number.MAX_SAFE_INTEGER);
  const limit = Number(url.searchParams.get('limit') ?? 100);
  const ruleUID = url.searchParams.get('alertUID');

  return Response.json(
    grafana.changes
      .filter((change) => change.time >= fromMs && change.time <= toMs)
      .filter((change) => ruleUID === null || toChangeRuleUID(change) === ruleUID)
      .toSorted((left, right) => right.time - left.time)
      .slice(0, limit)
      .map((change) =>
        Object.assign(structuredClone(change), {
          alertUID: toChangeRuleUID(change),
          alertName: getTag(change.tags, 'alertname'),
        }),
      ),
  );
}
