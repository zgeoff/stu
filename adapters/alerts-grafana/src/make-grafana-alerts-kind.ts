import type { BlindRun, Fault, FetchHTTP, Kind, KindContext, KindResult } from '@stu/model';
import { match } from 'ts-pattern';
import { z } from 'zod';
import { collectMissedEpisodes } from './collect-missed-episodes.ts';
import { readAlertList } from './grafana/read-alert-list.ts';
import { readStateChanges } from './grafana/read-state-changes.ts';
import { pickAlertFaults } from './pick-alert-faults.ts';
import { pickHeartbeatFaults } from './pick-heartbeat-faults.ts';
import type { GrafanaAlert, GrafanaRead, GrafanaSource } from './types.ts';

const GRAFANA_PARAMS = z.strictObject({
  grafanaURL: z.url(),

  // a Grafana token that can read the alert list and the alert state history, such as a Viewer's
  token: z.string().min(1),

  // what the check reads, from the stu watcher's table in the observability design
  watch: z.enum(['path', 'owner', 'agent-backstop', 'agent', 'heartbeat', 'missed']),
});

export interface GrafanaAlertsPorts {
  readonly fetch: FetchHTTP;
}

// The matchers of the alert list each watch reads.
const ALERT_MATCHERS = {
  path: ['grafana_folder="alert-path"'],
  owner: ['acts="owner"'],
  'agent-backstop': ['acts="agent"'],
  agent: ['acts="agent"'],
  heartbeat: ['alertname="Heartbeat"', 'grafana_folder="alert-path"'],
} as const;

// Grafana hands an alert to its alert list a few seconds after the evaluation it stamps, so an alert
// that started just before the last run may have been out of sight then.
const WRITE_LAG_MS = 30_000;

export function makeGrafanaAlertsKind(ports: GrafanaAlertsPorts): Kind {
  return async (params, context) => {
    const grafana = GRAFANA_PARAMS.parse(params);

    const source: GrafanaSource = {
      fetch: ports.fetch,
      base: grafana.grafanaURL.replace(/\/$/u, ''),
      token: grafana.token,
    };

    const atMs = context.at.epochMilliseconds;

    const result = await match(grafana.watch)
      .returnType<Promise<KindResult>>()
      .with('heartbeat', async () => {
        const read = await readAlertList(source, ALERT_MATCHERS.heartbeat);

        return pickHeartbeatFaults(read, atMs);
      })
      .with('missed', () => readMissedFaults(source, context))
      .with('path', 'owner', 'agent-backstop', 'agent', async (watch) => {
        const [read, heartbeat] = await Promise.all([
          readAlertList(source, ALERT_MATCHERS[watch]),
          readAlertList(source, ALERT_MATCHERS.heartbeat),
        ]);

        return match(read)
          .returnType<KindResult>()
          .with({ kind: 'read' }, (alerts) =>
            pickAlertFaults(watch, alerts.value, {
              atMs,
              startedAfterMs:
                context.lastSeenAt === null
                  ? null
                  : context.lastSeenAt.epochMilliseconds - WRITE_LAG_MS,
            }),
          )
          .with({ kind: 'unread' }, (unread) => pickBlindOrThrow(unread.reason, heartbeat))
          .exhaustive();
      })
      .exhaustive();

    return result;
  };
}

// A first run reads this far back.
const FIRST_LOOK_BACK_MS = 60 * 60_000;

// A PC off for longer than this hears only of the latest week.
const MAX_LOOK_BACK_MS = 7 * 24 * 60 * 60_000;
const MAX_CHANGES = 5000;

async function readMissedFaults(source: GrafanaSource, context: KindContext): Promise<KindResult> {
  const atMs = context.at.epochMilliseconds;
  const lastSeenMs = context.lastSeenAt?.epochMilliseconds ?? null;
  const sinceMs = Math.max(lastSeenMs ?? atMs - FIRST_LOOK_BACK_MS, atMs - MAX_LOOK_BACK_MS);

  // An episode counts when it began after this, the last read less Grafana's lag.
  const countFromMs = sinceMs - WRITE_LAG_MS;

  const [read, heartbeat] = await Promise.all([
    readStateChanges(source, { fromMs: countFromMs, toMs: atMs, limit: MAX_CHANGES }),
    readAlertList(source, ALERT_MATCHERS.heartbeat),
  ]);

  return match(read)
    .returnType<KindResult>()
    .with({ kind: 'unread' }, (unread) => pickBlindOrThrow(unread.reason, heartbeat))
    .with({ kind: 'read' }, (history) => {
      const isCut = history.value.length >= MAX_CHANGES;
      const isClipped = lastSeenMs !== null && lastSeenMs < countFromMs;

      return [
        ...collectMissedEpisodes(history.value, countFromMs),
        ...(isCut ? [buildCutNotice(countFromMs)] : []),
        ...(isClipped ? [buildClipNotice(lastSeenMs, countFromMs)] : []),
      ];
    })
    .exhaustive();
}

const BLIND: BlindRun = { isBlind: true };

// A check that can't read Grafana runs blind while the heartbeat check can't read it either, because
// the heartbeat check then tells stu why. Otherwise nothing else tells stu, so the check throws.
function pickBlindOrThrow(
  reason: string,
  heartbeat: GrafanaRead<readonly GrafanaAlert[]>,
): KindResult {
  return match(heartbeat)
    .returnType<KindResult>()
    .with({ kind: 'unread' }, () => BLIND)
    .with({ kind: 'read' }, () => {
      throw new Error(reason);
    })
    .exhaustive();
}

function buildCutNotice(sinceMs: number): Fault {
  const since = Temporal.Instant.fromEpochMilliseconds(sinceMs).toString();

  return {
    key: `cut/${since}`,
    line: `Grafana's alert state history holds more than ${MAX_CHANGES} changes since ${since}, so stu-watch read only the newest; look in Grafana for older episodes`,
    isNotice: true,
  };
}

function buildClipNotice(lastSeenMs: number, sinceMs: number): Fault {
  const lastSeen = Temporal.Instant.fromEpochMilliseconds(lastSeenMs).toString();
  const since = Temporal.Instant.fromEpochMilliseconds(sinceMs).toString();

  return {
    key: `clip/${since}`,
    line: `stu-watch last read Grafana's alert state history at ${lastSeen}, and reads back only to ${since}; look in Grafana for episodes between the two`,
    isNotice: true,
  };
}
