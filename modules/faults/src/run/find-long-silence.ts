import type { CheckConfig, Reported } from '@stu/model';
import { findOwn } from '../find-own.ts';

// The ISO time since which stu may have missed messages, when that is long ago. It is the first
// failed send, or the last run before the watcher stopped.
export function findLongSilence(
  reported: Reported,
  checks: readonly CheckConfig[],
  atMs: number,
): string | null {
  // the summary is owed already, whatever the clock says since
  if (reported.silence !== undefined && reported.silence.sendKey !== null) {
    return reported.silence.since;
  }

  const [since] = [
    ...collectFailedSince(reported).filter((time) => isLong(atMs - toEpochMs(time))),
    ...collectStoppedSince(reported, checks, atMs),
  ];

  return since ?? null;
}

// A file with owed messages and no silence comes from a watcher that kept none, or from a run killed
// before its first send. The oldest open owed gives the time. A recovery owed gives none, because its
// fault can have opened long before the recovery was owed.
function collectFailedSince(reported: Reported): string[] {
  return reported.silence === undefined
    ? Object.values(reported.faults)
        .filter((fault) => fault.owed === 'open' && fault.isNotice !== true)
        .map((fault) => fault.since)
        .toSorted()
        .slice(0, 1)
    : [reported.silence.since];
}

// Messages owed for this long are old news.
const LONG_SILENCE_MS = 60 * 60_000;

// A silence that starts later than now began while the clock was ahead, so its length says nothing.
function isLong(durationMs: number): boolean {
  return durationMs < 0 || durationMs >= LONG_SILENCE_MS;
}

function toEpochMs(time: string): number {
  return Temporal.Instant.from(time).epochMilliseconds;
}

// A running watcher runs each check on time, so a check this late means that the watcher stopped.
const LATE_MS = 5 * 60_000;

function collectStoppedSince(
  reported: Reported,
  checks: readonly CheckConfig[],
  atMs: number,
): string[] {
  return checks
    .flatMap((check) => {
      const lastRun = findOwn(reported.lastRun, check.id);
      const lateAfterMs = Math.max(LONG_SILENCE_MS, (check.everyMin ?? 0) * 60_000 + LATE_MS);

      return lastRun !== undefined && atMs - toEpochMs(lastRun) >= lateAfterMs ? [lastRun] : [];
    })
    .toSorted();
}
