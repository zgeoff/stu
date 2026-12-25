import type { Reported } from '@stu/model';
import { findOwn } from '../find-own.ts';

// The time a check's last run returned faults. The reported file holds it under lastSeen only for a
// check whose last run threw or ran blind; otherwise its last run gives it. Null: no run has.
export function pickLastSeen(reported: Reported, check: string): string | null {
  const held = reported.lastSeen === undefined ? undefined : findOwn(reported.lastSeen, check);

  return held === undefined ? (findOwn(reported.lastRun, check) ?? null) : held;
}
