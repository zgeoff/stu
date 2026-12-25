import { createHash } from 'node:crypto';
import type { Fault } from '@stu/model';
import { formatUntrustedLine, isTrustedRule } from './format-alert-line.ts';
import { isWatchedBy } from './is-watched-by.ts';
import type { RuleBook, StateChange } from './types.ts';

export interface EpisodeOptions {
  // Grafana's rules, which place each episode's rule in its folder
  readonly rules: RuleBook;
  readonly trustedFolders: ReadonlySet<string>;
}

export function collectMissedEpisodes(
  changes: readonly StateChange[],
  sinceMs: number,
  options: EpisodeOptions,
): Fault[] {
  const instances = Map.groupBy(changes, (change) => `${change.alertID}\n${toSortedTags(change)}`);

  return [...instances].flatMap(([instance, instanceChanges]) => {
    const ordered = instanceChanges.toSorted(
      (left, right) => left.timeMs - right.timeMs || left.id - right.id,
    );

    const [first] = ordered;

    if (first === undefined) {
      return [];
    }

    const labels = parseTags(first.tags);
    const instanceID = createHash('sha256').update(instance).digest('hex').slice(0, 16);
    const rule = options.rules.get(first.alertUID ?? '');

    const isWatched = isWatchedBy('missed', {
      labels: Object.fromEntries(labels),
      folder: rule?.folder ?? null,
    });

    return isWatched
      ? collectEpisodes(
          ordered,
          { labels, instanceID, isTrusted: isTrustedRule(rule, options.trustedFolders) },
          sinceMs,
        )
      : [];
  });
}

function toSortedTags(change: StateChange): string {
  return change.tags.toSorted().join('\n');
}

// A tag is name:value, and a value can hold a colon.
function parseTags(tags: readonly string[]): Map<string, string> {
  return new Map(
    tags.toSorted().flatMap((tag) => {
      const at = tag.indexOf(':');

      return at === -1 ? [] : [[tag.slice(0, at), tag.slice(at + 1)] as const];
    }),
  );
}

interface AlertInstance {
  readonly labels: ReadonlyMap<string, string>;

  // stable for the rule and its labels, so the episode's key is the same on every run
  readonly instanceID: string;

  // Grafana's rule list places the rule in a folder stu-watch trusts
  readonly isTrusted: boolean;
}

function collectEpisodes(
  ordered: readonly StateChange[],
  instance: AlertInstance,
  sinceMs: number,
): Fault[] {
  const episodes: Fault[] = [];
  let startMs: number | null = null;

  for (const change of ordered) {
    if (isFiring(change.current) && !isFiring(change.previous)) {
      startMs = change.timeMs;
    } else if (isFiring(change.previous) && !isFiring(change.current)) {
      if (startMs !== null && startMs > sinceMs) {
        episodes.push(buildEpisodeNotice(instance, startMs, change.timeMs));
      }

      startMs = null;
    }
  }

  return episodes;
}

// Grafana writes a firing state as Alerting, or with a reason, such as "Alerting (Error)". An alert
// held by its rule's keep-firing-for time is Recovering, and still fires.
function isFiring(state: string): boolean {
  return state.startsWith('Alerting') || state.startsWith('Recovering');
}

function buildEpisodeNotice(instance: AlertInstance, startMs: number, endMs: number): Fault {
  // the author of a rule in a folder stu-watch doesn't trust wrote its name too
  const name = instance.isTrusted
    ? (instance.labels.get('alertname') ?? 'an alert with no alertname')
    : 'an alert';

  const start = formatTime(startMs);
  const lead = `${name} fired from ${start} to ${formatTime(endMs)}, between two runs of stu-watch, and has cleared`;

  const shown = [...instance.labels]
    .filter(([label]) => label !== 'alertname')
    .map(([label, value]) => `${label}=${JSON.stringify(value)}`);

  return {
    key: `${instance.isTrusted ? name : 'untrusted'}/${instance.instanceID}/${start}`,
    line: instance.isTrusted
      ? `${lead}${shown.length === 0 ? '' : ` · Labels: ${shown.join(',')}`}`
      : formatUntrustedLine(lead),
    isNotice: true,
  };
}

function formatTime(epochMs: number): string {
  return Temporal.Instant.fromEpochMilliseconds(epochMs).toString();
}
