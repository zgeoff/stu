import { match } from 'ts-pattern';

// What the stand-in Grafana holds for one pass of the watcher: an owner alert firing beside a fresh
// Heartbeat alert, the Heartbeat alert alone, or no answer but a 503 from the proxy in front of it.
export type StandInGrafana = 'firing' | 'clear' | 'down';

// The bearer token the watcher's config gives its alerts-grafana checks.
export const STAND_IN_GRAFANA_TOKEN = 'verify-grafana-token';
const ALERT_LIST_PATH = '/api/alertmanager/grafana/api/v2/alerts';

// Answers as Grafana 13 does: its alert list filtered by name="value" matchers, and an empty alert
// state history.
export function answerStandInGrafana(
  grafana: StandInGrafana,
  request: Request,
  nowMs: number,
): Response {
  if (request.headers.get('authorization') !== `Bearer ${STAND_IN_GRAFANA_TOKEN}`) {
    return new Response(null, { status: 401 });
  }

  if (grafana === 'down') {
    return new Response('no healthy upstream', { status: 503 });
  }

  const url = new URL(request.url);

  if (url.pathname === '/api/annotations') {
    return Response.json([]);
  }

  if (url.pathname !== ALERT_LIST_PATH) {
    return new Response(null, { status: 404 });
  }

  const matchers = url.searchParams.getAll('filter').map((filter) => parseMatcher(filter));

  return Response.json(
    collectAlerts(grafana, nowMs).filter((alert) =>
      matchers.every(([name, value]) => alert.labels[name] === value),
    ),
  );
}

function parseMatcher(filter: string): [string, string] {
  const at = filter.indexOf('=');

  return [filter.slice(0, at), String(JSON.parse(filter.slice(at + 1)))];
}

interface StandInAlert {
  readonly labels: Readonly<Record<string, string>>;
  readonly annotations: Readonly<Record<string, string>>;
  readonly fingerprint: string;
  readonly startsAt: string;
}

function collectAlerts(grafana: 'firing' | 'clear', nowMs: number): StandInAlert[] {
  const startsAt = new Date(nowMs - 60_000).toISOString();

  const heartbeat: StandInAlert = {
    labels: { alertname: 'Heartbeat', grafana_folder: 'alert-path' },
    annotations: { scrapedAt: String(Math.floor(nowMs / 1000)) },
    fingerprint: 'a1b2c3d4e5f60718',
    startsAt,
  };

  const owner: StandInAlert = {
    labels: {
      alertname: 'VerifyDiskFull',
      acts: 'owner',
      grafana_folder: 'services',
    },
    annotations: { summary: 'the verify disk is 95% full' },
    fingerprint: '0f1e2d3c4b5a6978',
    startsAt,
  };

  return match(grafana)
    .with('firing', () => [heartbeat, owner])
    .with('clear', () => [heartbeat])
    .exhaustive();
}
