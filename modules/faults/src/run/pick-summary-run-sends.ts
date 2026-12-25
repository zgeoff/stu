import type { Reported } from '@stu/model';
import { collectOwedSendKeys } from '../state/collect-owed-send-keys.ts';

export type RunSend =
  | { readonly kind: 'summary' }
  | { readonly kind: 'owed'; readonly sendKey: string };

// The sends of a run after a long silence: the summary, when one is owed, then each message still
// owed, which is a notice's, because the summary leaves notices out. A notice never waits on the
// summary, so a summary that atc refuses holds back no notice.
export function pickSummaryRunSends(reported: Reported): RunSend[] {
  const isSummaryOwed = reported.silence !== undefined && reported.silence.sendKey !== null;

  return [
    ...(isSummaryOwed ? [{ kind: 'summary' as const }] : []),
    ...collectOwedSendKeys(reported).map((sendKey) => ({ kind: 'owed' as const, sendKey })),
  ];
}
