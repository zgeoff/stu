import type { Reported, ReportedFault } from '@stu/model';

export type FaultEntry = readonly [key: string, fault: ReportedFault];

// The open faults that no part of the owed summary has listed to stu yet, in the order they opened.
export function collectUntoldFaults(reported: Reported): FaultEntry[] {
  const told = reported.silence?.faultsTold ?? [];

  return Object.entries(reported.faults).filter(
    ([key, fault]) => fault.isNotice !== true && fault.owed === null && !told.includes(key),
  );
}
