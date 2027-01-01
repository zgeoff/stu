import type { Fault, FetchHTTP, Kind, KindContext, KindResult } from '@stu/model';
import type { Clock } from '@zgeoff/std';
import { match } from 'ts-pattern';
import { z } from 'zod';
import { buildRuleBook } from './build-rule-book.ts';
import { collectMissedEpisodes } from './collect-missed-episodes.ts';
import { isTrustedRule } from './format-alert-line.ts';
import { formatGrafanaDownKey } from './format-grafana-down-key.ts';
import { readAlertList } from './grafana/read-alert-list.ts';
import { readRuleList } from './grafana/read-rule-list.ts';
import { readStateChanges } from './grafana/read-state-changes.ts';
import { GRAFANA_WATCH_SCHEMA, isWatchedBy } from './is-watched-by.ts';
import { pickAlertFaults } from './pick-alert-faults.ts';
import { pickHeartbeatFaults } from './pick-heartbeat-faults.ts';
import type {
  GrafanaAlert,
  GrafanaRead,
  GrafanaSource,
  GrafanaView,
  RuleBook,
  StateChange,
} from './types.ts';

const GRAFANA_PARAMS = z.strictObject({
  grafanaURL: z.url(),

  // a Grafana token that can read the alert list and the alert state history, such as a Viewer's
  token: z.string().min(1),

  // what the check reads, from the stu watcher's table in the observability design
  watch: GRAFANA_WATCH_SCHEMA,

  // the UIDs of the Grafana folders whose alerts stu hears in full. An alert whose rule sits in any
  // other folder reaches stu with none of the text its rule's author wrote, because whoever may edit
  // a folder writes its rules.
  trustedFolders: z.array(z.string().min(1)).default([]),
});

export interface GrafanaAlertsPorts {
  readonly fetch: FetchHTTP;

  // the watcher's clock, which times each request to Grafana out
  readonly clock: Pick<Clock, 'sleep'>;
}

// A run's reads of one Grafana, which its checks share.
interface RunReads {
  readonly alerts: Promise<GrafanaRead<GrafanaAlert[]>>;
  readonly rules: Promise<GrafanaRead<RuleBook>>;
}

export function makeGrafanaAlertsKind(ports: GrafanaAlertsPorts): Kind {
  const reads = new Map<string, RunReads>();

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

    const read = {
      alerts: readAlertList(source),
      rules: readRuleBook(source),
    };

    reads.set(key, read);

    return read;
  };

  const run: Kind = async (params, context) => {
    const grafana = GRAFANA_PARAMS.parse(params);

    const source: GrafanaSource = {
      fetch: ports.fetch,
      clock: ports.clock,
      base: grafana.grafanaURL.replace(/\/$/u, ''),
      token: grafana.token,
    };

    const atMs = context.at.epochMilliseconds;
    const runReads = readRunView(source, context.at.toString());
    const view = joinView(runReads);
    const downKey = formatGrafanaDownKey(source);

    const trustedFolders = new Set(grafana.trustedFolders);

    const result = await match(grafana.watch)
      .returnType<Promise<KindResult>>()
      .with('heartbeat', async () => {
        const read = await view;

        return [
          ...pickHeartbeatFaults(pickHeartbeats(read, trustedFolders), atMs, downKey),
          ...(read.kind === 'read' ? pickTitleClashes(read.value.rules, trustedFolders) : []),
        ];
      })
      .with('missed', () =>
        readMissedFaults(source, context, { rules: runReads.rules, trustedFolders, downKey }),
      )
      .with('path', 'owner', 'agent-backstop', async (watch) => {
        const read = await view;

        return match(read)
          .returnType<KindResult>()
          .with({ kind: 'read' }, (held) =>
            pickAlertFaults(watch, held.value.alerts, {
              atMs,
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

  return Object.assign(run, { checkParams });
}

async function readRuleBook(source: GrafanaSource): Promise<GrafanaRead<RuleBook>> {
  const read = await readRuleList(source);

  return read.kind === 'read' ? { kind: 'read', value: buildRuleBook(read.value) } : read;
}

// The alert list and the rule list, which together say which folder each alert is from.
async function joinView(reads: RunReads): Promise<GrafanaRead<GrafanaView>> {
  const [alerts, rules] = await Promise.all([reads.alerts, reads.rules]);

  if (alerts.kind === 'unread') {
    return alerts;
  }

  if (rules.kind === 'unread') {
    return rules;
  }

  return { kind: 'read', value: { alerts: alerts.value, rules: rules.value } };
}

// Only a Heartbeat from a trusted folder counts, so a fresh one from another folder can't hide a
// stalled Grafana.
function pickHeartbeats(
  read: GrafanaRead<GrafanaView>,
  trustedFolders: ReadonlySet<string>,
): GrafanaRead<GrafanaView['alerts']> {
  return match(read)
    .returnType<GrafanaRead<GrafanaView['alerts']>>()
    .with({ kind: 'read' }, (held) => ({
      kind: 'read',
      value: held.value.alerts.filter((alert) => {
        const rule = held.value.rules.get(alert.labels['__alert_rule_uid__'] ?? '');

        return (
          isTrustedRule(rule, trustedFolders) &&
          isWatchedBy('heartbeat', { labels: alert.labels, folder: rule.folder })
        );
      }),
    }))
    .with({ kind: 'unread' }, (unread) => unread)
    .exhaustive();
}

// The watches find the alert-path folder by its title, so another folder that takes the title of a
// folder the heartbeat check trusts hides the Heartbeat and every alert-path alert; this says why.
function pickTitleClashes(rules: RuleBook, trustedFolders: ReadonlySet<string>): Fault[] {
  const clashed = new Set(
    [...rules.values()]
      .filter((rule) => rule.folder === null && trustedFolders.has(rule.folderUID))
      .map((rule) => rule.folderUID),
  );

  return [...clashed].map((folderUID) => ({
    key: `folder-title/${folderUID}`,
    line: `another Grafana folder holds rules under the title of trusted folder ${folderUID}, so no check can find that folder's alerts by its title; rename or remove the other folder`,
  }));
}

interface MissedReads {
  readonly rules: Promise<GrafanaRead<RuleBook>>;
  readonly trustedFolders: ReadonlySet<string>;
  readonly downKey: string;
}

// A first run reads this far back.
const FIRST_LOOK_BACK_MS = 60 * 60_000;

// A PC off for longer than this hears only of the latest week.
const MAX_LOOK_BACK_MS = 7 * 24 * 60 * 60_000;
const MAX_CHANGES = 5000;

// Grafana writes an alert's state change to its state history a few seconds after the evaluation it
// stamps, so an episode that started just before the last run may have been out of sight then.
const WRITE_LAG_MS = 30_000;

// The missed check needs the rule list to tell a trusted rule from another, so it runs blind while
// the rule list can't be read, and the heartbeat check tells stu why. It reads the history whatever
// the alert list does. A state history that fails throws, because nothing else tells stu.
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

  const [read, rules] = await Promise.all([readStateChanges(source, window), reads.rules]);

  if (rules.kind === 'unread') {
    return buildBlindRun(rules.reason, reads.downKey);
  }

  if (read.kind === 'unread') {
    throw new Error(read.reason);
  }

  const options = { rules: rules.value, trustedFolders: reads.trustedFolders };
  const isClipped = lastSeenMs !== null && lastSeenMs < countFromMs;
  const clipNotices = isClipped ? [buildClipNotice(lastSeenMs, countFromMs)] : [];

  if (read.value.length < MAX_CHANGES) {
    return [...collectMissedEpisodes(read.value, countFromMs, options), ...clipNotices];
  }

  // Grafana keeps the newest changes of every rule, so a busy rule can push a trusted rule's episode
  // out of the read. Each trusted rule gets a read of its own, since only an instance's labels, which
  // its query can set, say whether the missed watch reports it.
  const trustedUIDs = [...options.rules]
    .filter(([, rule]) => isTrustedRule(rule, options.trustedFolders))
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

// The params a check can get wrong whatever its token holds, such as a watch the kind no longer has.
const SECRET_FREE_PARAMS = z.looseObject({ watch: GRAFANA_WATCH_SCHEMA });

function checkParams(params: Readonly<Record<string, unknown>>): void {
  SECRET_FREE_PARAMS.parse(params);
}
