import type { Reported, ReportedFault } from '@stu/model';

const OWED_IN_ORDER = ['open', 'clear'] as const;

// Each send key once, in the order of the faults that owe it. The opens go ahead of the recoveries,
// so a run of recoveries never holds back a fault stu hasn't heard of.
export function collectOwedSendKeys(
  reported: Reported,
  kinds: readonly ReportedFault['owed'][] = OWED_IN_ORDER,
): string[] {
  return [
    ...new Set(
      kinds.flatMap((kind) =>
        Object.values(reported.faults).flatMap((fault) =>
          fault.owed !== kind || fault.sendKey === null ? [] : [fault.sendKey],
        ),
      ),
    ),
  ];
}
