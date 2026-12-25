import type { Fault, FetchHTTP, Kind, KindContext, KindResult } from '@stu/model';
import { match } from 'ts-pattern';
import { z } from 'zod';
import { buildRuleBook } from './build-rule-book.ts';
import { collectMissedEpisodes } from './collect-missed-episodes.ts';
import { isTrustedRule } from './format-alert-line.ts';
import { formatGrafanaDownKey } from './format-grafana-down-key.ts';
import { readAlertList } from './grafana/read-alert-list.ts';
import { readRuleList } from './grafana/read-rule-list.ts';
import { readStateChanges } from './grafana/read-state-changes.ts';
import { isWatchedBy } from './is-watched-by.ts';
import { pickAlertFaults } from './pick-alert-faults.ts';
import { pickHeartbeatFaults } from './pick-heartbeat-faults.ts';
import type { GrafanaRead, GrafanaSource, GrafanaView, StateChange } from './types.ts';

const GRAFANA_PARAMS = z.strictObject({
  grafanaURL: z.url(),

  // a Grafana token that can read the alert list and the alert state history, such as a Viewer's
  token: z.string().min(1),

  // what the check reads, from the stu watcher's table in the observability design
  watch: z.enum(['path', 'owner', 'agent-backstop', 'agent', 'heartbeat', 'missed']),

  // the titles of the Grafana folders whose alerts stu hears in full. An alert whose rule sits in
  // another folder, or in a folder whose title another shares, reaches stu with none of the text its
  // rule's author wrote, because whoever may edit a folder writes its rules.
  trustedFolders: z.array(z.string().min(1)).default([]),
});

export interface GrafanaAlertsPorts {
  readonly fetch: FetchHTTP;

  // an abort signal that fires once a request has taken this long
  readonly startDeadline: (timeoutMs: number) => AbortSignal;
}

// Grafana hands an alert to its alert list a few seconds after the evaluation it stamps, so an alert
// that started just before the last run may have been out of sight then.
const WRITE_LAG_MS = 30_000;

export function makeGrafanaAlertsKind(ports: GrafanaAlertsPorts): Kind {
  const reads = new Map<string, Promise<GrafanaRead<GrafanaView>>>();

  // The checks of one run share one read of each Grafana's alerts and rules, so every check sees what
  // the heartbeat check sees: a check runs blind only when the heartbeat check reports the same
  // failure.
  const readRunView = (source: GrafanaSource, at: string) => {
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

    const read = readView(source);

    reads.set(key, read);

    return read;
  };

  return async (params, context) => {
    const grafana = GRAFANA_PARAMS.parse(params);

    const source: GrafanaSource = {
      fetch: ports.fetch,
      startDeadline: ports.startDeadline,
      base: grafana.grafanaURL.replace(/\/$/u, ''),
      token: grafana.token,
    };

    const atMs = context.at.epochMilliseconds;
    const view = readRunView(source, context.at.toString());
    const downKey = formatGrafanaDownKey(source);

    const trustedFolders = new Set(grafana.trustedFolders);

    const result = await match(grafana.watch)
      .returnType<Promise<KindResult>>()
      .with('heartbeat', async () => {
        const read = await view;

        return pickHeartbeatFaults(pickHeartbeats(read), atMs, downKey);
      })
      .with('missed', () => readMissedFaults(source, context, { view, trustedFolders, downKey }))
      .with('path', 'owner', 'agent-backstop', 'agent', async (watch) => {
        const read = await view;

        return match(read)
          .returnType<KindResult>()
          .with({ kind: 'read' }, (held) =>
            pickAlertFaults(watch, held.value.alerts, {
              atMs,
              startedAfterMs:
                context.lastSeenAt === null
                  ? null
                  : context.lastSeenAt.epochMilliseconds - WRITE_LAG_MS,
              rules: held.value.rules,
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

// The alert list and the rule list, which together say which folder each alert is from.
async function readView(source: GrafanaSource): Promise<GrafanaRead<GrafanaView>> {
  const [alerts, rules] = await Promise.all([readAlertList(source), readRuleList(source)]);

  if (alerts.kind === 'unread') {
    return alerts;
  }

  if (rules.kind === 'unread') {
    return rules;
  }

  return { kind: 'read', value: { alerts: alerts.value, rules: buildRuleBook(rules.value) } };
}

function pickHeartbeats(read: GrafanaRead<GrafanaView>): GrafanaRead<GrafanaView['alerts']> {
  return match(read)
    .returnType<GrafanaRead<GrafanaView['alerts']>>()
    .with({ kind: 'read' }, (held) => ({
      kind: 'read',
      value: held.value.alerts.filter((alert) =>
        isWatchedBy('heartbeat', {
          labels: alert.labels,
          folder: held.value.rules.get(alert.labels['__alert_rule_uid__'] ?? '')?.folder ?? null,
        }),
      ),
    }))
    .with({ kind: 'unread' }, (unread) => unread)
    .exhaustive();
}

interface MissedReads {
  readonly view: Promise<GrafanaRead<GrafanaView>>;
  readonly trustedFolders: ReadonlySet<string>;
  readonly downKey: string;
}

// A first run reads this far back.
const FIRST_LOOK_BACK_MS = 60 * 60_000;

// A PC off for longer than this hears only of the latest week.
const MAX_LOOK_BACK_MS = 7 * 24 * 60 * 60_000;
const MAX_CHANGES = 5000;

// The missed check runs blind while the run's view of Grafana can't be read, because the heartbeat
// check then tells stu why, and without the rule list it can't tell a trusted rule from another. A
// state history that fails alone throws, because nothing else tells stu.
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
  const window = { fromMs: countFromMs, toMs: atMs, limit: MAX_CHANGES };

  const [read, view] = await Promise.all([readStateChanges(source, window), reads.view]);

  if (view.kind === 'unread') {
    return buildBlindRun(view.reason, reads.downKey);
  }

  if (read.kind === 'unread') {
    throw new Error(read.reason);
  }

  const options = { rules: view.value.rules, trustedFolders: reads.trustedFolders };
  const isClipped = lastSeenMs !== null && lastSeenMs < countFromMs;
  const clipNotices = isClipped ? [buildClipNotice(lastSeenMs, countFromMs)] : [];

  if (read.value.length < MAX_CHANGES) {
    return [...collectMissedEpisodes(read.value, countFromMs, options), ...clipNotices];
  }

  // Grafana keeps the newest changes of every rule, so a busy rule can push a trusted rule's episode
  // out of the read. Each trusted rule the missed watch reports gets a read of its own.
  const trustedUIDs = [...options.rules]
    .filter(
      ([, rule]) =>
        isTrustedRule(rule, options.trustedFolders) &&
        isWatchedBy('missed', { labels: rule.labels, folder: rule.folder }),
    )
    .map(([uid]) => uid);

  const ruleReads = await Promise.all(
    trustedUIDs.map((ruleUID) => readStateChanges(source, { ...window, ruleUID })),
  );

  const ruleChanges: StateChange[] = [];
  const ruleCuts: Fault[] = [];

  for (const [index, ruleRead] of ruleReads.entries()) {
    if (ruleRead.kind === 'unread') {
      throw new Error(ruleRead.reason);
    }

    ruleChanges.push(...ruleRead.value);

    if (ruleRead.value.length >= MAX_CHANGES) {
      const uid = trustedUIDs[index] ?? '';

      ruleCuts.push(buildRuleCutNotice(options.rules.get(uid)?.name ?? uid, countFromMs));
    }
  }

  const trusted = new Set(trustedUIDs);

  const changes = [
    ...read.value.filter((change) => !trusted.has(change.alertUID ?? '')),
    ...ruleChanges,
  ];

  return [
    ...collectMissedEpisodes(changes, countFromMs, options),
    buildCutNotice(countFromMs),
    ...ruleCuts,
    ...clipNotices,
  ];
}

// The heartbeat check of the same Grafana and token reports a read of the alert list or the rule
// list that fails under this key.
function buildBlindRun(reason: string, downKey: string): KindResult {
  return { isBlind: true, cause: { key: downKey, reason } };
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

function buildRuleCutNotice(ruleName: string, sinceMs: number): Fault {
  const since = Temporal.Instant.fromEpochMilliseconds(sinceMs).toString();

  return {
    key: `cut/${ruleName}/${since}`,
    line: `Grafana's alert state history holds more than ${MAX_CHANGES} changes of ${ruleName} since ${since}, so stu-watch read only the newest; look in Grafana for its older episodes`,
    isNotice: true,
  };
}

function buildCutNotice(sinceMs: number): Fault {
  const since = Temporal.Instant.fromEpochMilliseconds(sinceMs).toString();

  return {
    key: `cut/${since}`,
    line: `Grafana's alert state history holds more than ${MAX_CHANGES} changes since ${since}, so stu-watch read each trusted rule's history on its own, and may have missed episodes of alerts from folders it doesn't trust; look in Grafana for those`,
    isNotice: true,
  };
}
