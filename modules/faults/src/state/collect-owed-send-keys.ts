import type { Reported } from '@stu/model';

// Each send key once, in the order of the faults that owe it.
export function collectOwedSendKeys(reported: Reported): string[] {
  return [
    ...new Set(
      Object.values(reported.faults).flatMap((fault) =>
        fault.sendKey === null ? [] : [fault.sendKey],
      ),
    ),
  ];
}
