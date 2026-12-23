import type { CheckConfig, KindTable } from '@stu/model';
import type { OwnCheck } from './types.ts';

export interface OwnChecks {
  readonly checks: readonly CheckConfig[];
  readonly kinds: KindTable;
}

// Each one gets a kind of its own, so the engine opens, sends and clears its fault as any other.
export function buildOwnChecks(ownChecks: readonly OwnCheck[]): OwnChecks {
  return {
    checks: ownChecks.map((check) => ({ id: check.id, kind: check.id })),
    kinds: Object.fromEntries(
      ownChecks.map((check) => {
        const faults = check.fault === null ? [] : [check.fault];

        return [check.id, () => Promise.resolve(faults)];
      }),
    ),
  };
}
