import type { Reported } from '@stu/model';
import { collectOwedSendKeys } from '../state/collect-owed-send-keys.ts';

export type RunSend =
  | { readonly kind: 'summary' }
  | { readonly kind: 'owed'; readonly sendKey: string };

// The sends of a run after a long silence: each message still owed, which is a notice's, because the
// summary leaves notices out, then the summary, when one is owed. Notices go first, so a summary of
// many parts can't use up the run's send window before them.
export function pickSummaryRunSends(reported: Reported): RunSend[] {
  const isSummaryOwed = reported.silence !== undefined && reported.silence.sendKey !== null;

  return [
    ...collectOwedSendKeys(reported).map((sendKey) => ({ kind: 'owed' as const, sendKey })),
    ...(isSummaryOwed ? [{ kind: 'summary' as const }] : []),
  ];
}
