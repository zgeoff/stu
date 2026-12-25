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
  readonly time: number;
  readonly prevState: string;
  readonly newState: string;
  readonly tags: readonly string[];
}

// none: every request is answered. down: every request gets a 503, as from a proxy in front of a
// dead Grafana. history-down: the state history gets a 503, and the alert list is answered.
// garbled: every request gets a 200 with an HTML page, as from a login page in front of Grafana.
export type StubGrafanaOutage = 'none' | 'down' | 'history-down' | 'garbled';

// What a stub Grafana holds: the alerts its alert list gives and the alert state changes its
// annotations give, in the shapes Grafana 13 answers with.
export interface StubGrafana {
  // the bearer token it takes; any other authorization gets a 401
  token: string;
  outage: StubGrafanaOutage;
  alerts: StubGrafanaAlert[];
  changes: StubStateChange[];
}

// Answers Grafana's alert list, filtered by its name="value" matchers, and its alert annotations,
// filtered by time and limited, newest first, as Grafana does.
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
    return answerAlertList(grafana, url);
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

function answerAlertList(grafana: StubGrafana, url: URL): Response {
  const matchers = url.searchParams.getAll('filter').map((filter) => parseMatcher(filter));

  return Response.json(
    grafana.alerts
      .filter((alert) => matchers.every(([name, value]) => alert.labels[name] === value))
      .map((alert) =>
        Object.assign(structuredClone(alert), {
          endsAt: alert.startsAt,
          receivers: [{ name: 'alert-nowhere' }],
          status: { inhibitedBy: [], silencedBy: [], state: 'active' },
          updatedAt: alert.startsAt,
        }),
      ),
  );
}

function parseMatcher(filter: string): [string, string] {
  const at = filter.indexOf('=');

  return [filter.slice(0, at), String(JSON.parse(filter.slice(at + 1)))];
}

function answerStateHistory(grafana: StubGrafana, url: URL): Response {
  const fromMs = Number(url.searchParams.get('from') ?? 0);
  const toMs = Number(url.searchParams.get('to') ?? Number.MAX_SAFE_INTEGER);
  const limit = Number(url.searchParams.get('limit') ?? 100);

  return Response.json(
    grafana.changes
      .filter((change) => change.time >= fromMs && change.time <= toMs)
      .toSorted((left, right) => right.time - left.time)
      .slice(0, limit)
      .map((change) =>
        Object.assign(structuredClone(change), { alertName: getTag(change.tags, 'alertname') }),
      ),
  );
}

function getTag(tags: readonly string[], name: string): string {
  return tags.find((tag) => tag.startsWith(`${name}:`))?.slice(name.length + 1) ?? '';
}
