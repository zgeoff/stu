import type { Reported } from '@stu/model';
import { findOwn } from '../find-own.ts';

// The time a check's last run returned faults, or null when no run has. Only lastSeen gives it, so
// a file from before lastSeen, whose lastRun counts runs that threw, gives no check a time.
export function pickLastSeen(reported: Reported, check: string): string | null {
  const held = reported.lastSeen === undefined ? undefined : findOwn(reported.lastSeen, check);

  return held ?? null;
}
