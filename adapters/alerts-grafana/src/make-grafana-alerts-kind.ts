import type { Fault, FetchHTTP, Kind, KindContext, KindResult } from '@stu/model';
import { match } from 'ts-pattern';
import { z } from 'zod';
import { collectMissedEpisodes } from './collect-missed-episodes.ts';
import { formatGrafanaDownKey } from './format-grafana-down-key.ts';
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

  // the Grafana folders whose alerts stu hears in full. Grafana sets an alert's folder, and only who
  // may edit a folder can put a rule in it, so an alert from any other folder reaches stu with only
  // its name and folder, and none of the text its rule's author wrote.
  trustedFolders: z.array(z.string().min(1)).default([]),
});

export interface GrafanaAlertsPorts {
  readonly fetch: FetchHTTP;
}

// Grafana hands an alert to its alert list a few seconds after the evaluation it stamps, so an alert
// that started just before the last run may have been out of sight then.
const WRITE_LAG_MS = 30_000;

export function makeGrafanaAlertsKind(ports: GrafanaAlertsPorts): Kind {
  const reads = new Map<string, Promise<GrafanaRead<GrafanaAlert[]>>>();

  // The checks of one run share one read of each Grafana's alert list, so every check sees what the
  // heartbeat check sees: a check runs blind only when the heartbeat check reports the same failure.
  const readRunAlertList = (source: GrafanaSource, at: string) => {
    const key = `${at}\n${source.base}\n${source.token}`;

    for (const held of reads.keys()) {
      if (!held.startsWith(`${at}\n`)) {
        reads.delete(held);
      }
    }

    const held = reads.get(key);

    if (held !== undefined) {
      return held;
    }

    const read = readAlertList(source);

    reads.set(key, read);

    return read;
  };

  return async (params, context) => {
    const grafana = GRAFANA_PARAMS.parse(params);

    const source: GrafanaSource = {
      fetch: ports.fetch,
      base: grafana.grafanaURL.replace(/\/$/u, ''),
      token: grafana.token,
    };

    const atMs = context.at.epochMilliseconds;
    const list = readRunAlertList(source, context.at.toString());
    const downKey = formatGrafanaDownKey(source);

    const trustedFolders = new Set(grafana.trustedFolders);

    const result = await match(grafana.watch)
      .returnType<Promise<KindResult>>()
      .with('heartbeat', async () => {
        const read = await list;

        return pickHeartbeatFaults(pickWatched(read, 'heartbeat'), atMs, downKey);
      })
      .with('missed', () => readMissedFaults(source, context, { list, trustedFolders }))
      .with('path', 'owner', 'agent-backstop', 'agent', async (watch) => {
        const read = await list;

        return match(pickWatched(read, watch))
          .returnType<KindResult>()
          .with({ kind: 'read' }, (alerts) =>
            pickAlertFaults(watch, alerts.value, {
              atMs,
              startedAfterMs:
                context.lastSeenAt === null
                  ? null
                  : context.lastSeenAt.epochMilliseconds - WRITE_LAG_MS,
              trustedFolders,
            }),
          )
          .with({ kind: 'unread' }, (unread) => buildBlindRun(unread.reason, downKey))
          .exhaustive();
      })
      .exhaustive();

    return result;
  };
}

// The labels of the alerts each watch reads.
const WATCH_LABELS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  path: { grafana_folder: 'alert-path' },
  owner: { acts: 'owner' },
  'agent-backstop': { acts: 'agent' },
  agent: { acts: 'agent' },
  heartbeat: { alertname: 'Heartbeat', grafana_folder: 'alert-path' },
};

function pickWatched(
  read: GrafanaRead<GrafanaAlert[]>,
  watch: string,
): GrafanaRead<GrafanaAlert[]> {
  const labels = Object.entries(WATCH_LABELS[watch] ?? {});

  return match(read)
    .returnType<GrafanaRead<GrafanaAlert[]>>()
    .with({ kind: 'read' }, (alerts) => ({
      kind: 'read',
      value: alerts.value.filter((alert) =>
        labels.every(([name, value]) => alert.labels[name] === value),
      ),
    }))
    .with({ kind: 'unread' }, (unread) => unread)
    .exhaustive();
}

interface MissedReads {
  readonly list: Promise<GrafanaRead<GrafanaAlert[]>>;
  readonly trustedFolders: ReadonlySet<string>;
}

// A first run reads this far back.
const FIRST_LOOK_BACK_MS = 60 * 60_000;

// A PC off for longer than this hears only of the latest week.
const MAX_LOOK_BACK_MS = 7 * 24 * 60 * 60_000;
const MAX_CHANGES = 5000;

async function readMissedFaults(
  source: GrafanaSource,
  context: KindContext,
  reads: MissedReads,
): Promise<KindResult> {
  const atMs = context.at.epochMilliseconds;
  const lastSeenMs = context.lastSeenAt?.epochMilliseconds ?? null;
  const sinceMs = Math.max(lastSeenMs ?? atMs - FIRST_LOOK_BACK_MS, atMs - MAX_LOOK_BACK_MS);

  // An episode counts when it began after this, the last read less Grafana's lag.
  const countFromMs = sinceMs - WRITE_LAG_MS;

  const [read, list] = await Promise.all([
    readStateChanges(source, { fromMs: countFromMs, toMs: atMs, limit: MAX_CHANGES }),
    reads.list,
  ]);

  return match(read)
    .returnType<KindResult>()
    .with({ kind: 'unread' }, (unread) =>
      pickBlindOrThrow(unread.reason, list, formatGrafanaDownKey(source)),
    )
    .with({ kind: 'read' }, (history) => {
      const isCut = history.value.length >= MAX_CHANGES;
      const isClipped = lastSeenMs !== null && lastSeenMs < countFromMs;

      return [
        ...collectMissedEpisodes(history.value, countFromMs, reads.trustedFolders),
        ...(isCut ? [buildCutNotice(countFromMs)] : []),
        ...(isClipped ? [buildClipNotice(lastSeenMs, countFromMs)] : []),
      ];
    })
    .exhaustive();
}

// The missed check runs blind while the run's alert list can't be read either, because the heartbeat
// check then tells stu why. Otherwise nothing else tells stu, so the check throws.
function pickBlindOrThrow(
  reason: string,
  list: GrafanaRead<readonly GrafanaAlert[]>,
  downKey: string,
): KindResult {
  return match(list)
    .returnType<KindResult>()
    .with({ kind: 'unread' }, () => buildBlindRun(reason, downKey))
    .with({ kind: 'read' }, () => {
      throw new Error(reason);
    })
    .exhaustive();
}

// The heartbeat check of the same Grafana and token reports a read of the alert list that fails
// under this key.
function buildBlindRun(reason: string, downKey: string): KindResult {
  return { isBlind: true, cause: { key: downKey, reason } };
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
