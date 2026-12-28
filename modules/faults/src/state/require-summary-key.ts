import type { Reported } from '@stu/model';
import invariant from 'tiny-invariant';

export interface OwedSummary {
  readonly since: string;
  readonly sendKey: string;
  readonly partsTaken: readonly string[];
  readonly faultsTold: readonly string[];
}

export function requireSummaryKey(silence: Reported['silence']): OwedSummary {
  invariant(silence !== undefined && silence.sendKey !== null, 'the silence owes no summary');

  return {
    since: silence.since,
    sendKey: silence.sendKey,
    partsTaken: silence.partsTaken ?? [],
    faultsTold: silence.faultsTold ?? [],
  };
}
