import type { Reported, ReportedFault } from '@stu/model';
import invariant from 'tiny-invariant';
import { match } from 'ts-pattern';
import { findOwn } from '../find-own.ts';
import { buildNextSendKey } from './build-next-send-key.ts';
import { buildSendKey } from './build-send-key.ts';
import { getFaultPhase } from './get-fault-phase.ts';
import type { FaultPhase } from './get-fault-phase.ts';

export type FaultMove =
  | {
      readonly to: 'opening';
      readonly check: string;
      readonly line: string;
      readonly since: string;

      // the notices a check opens in one run share one send key for each batch, so stu gets one
      // message for each batch
      readonly isNotice?: true;
      readonly batch?: number;
    }
  | { readonly to: 'open' }
  | { readonly to: 'clearing' }
  | { readonly to: 'gone' }

  // an open notice leaves with no recovery
  | { readonly to: 'dropped' }

  // the owed send stays owed under the next send key, because atc will never run the current one
  | { readonly to: 'rekeyed' };

export function moveFault(reported: Reported, key: string, move: FaultMove): Reported {
  const held = findOwn(reported.faults, key);
  const from = getMovePhase(held);

  invariant(canMoveFault(from, move.to), `fault ${key} cannot move from ${from} to ${move.to}`);

  const { [key]: _, ...others } = reported.faults;

  return match(move)
    .with({ to: 'opening' }, (opening) => ({
      ...reported,
      faults: {
        ...others,
        [key]:
          opening.isNotice === true
            ? {
                check: opening.check,
                line: opening.line,
                since: opening.since,
                isNotice: true as const,
                owed: 'open' as const,
                sendKey: buildSendKey(formatNoticeBatch(opening), 'notice', opening.since),
              }
            : {
                check: opening.check,
                line: opening.line,
                since: opening.since,
                owed: 'open' as const,
                sendKey: buildSendKey(key, 'open', opening.since),
              },
      },
    }))
    .with({ to: 'open' }, () => ({
      ...reported,
      faults: {
        ...reported.faults,
        [key]: { ...requireHeld(held), owed: null, sendKey: null },
      },
    }))
    .with({ to: 'clearing' }, () => {
      const fault = requireHeld(held);

      return {
        ...reported,
        faults: {
          ...reported.faults,
          [key]: {
            ...fault,
            owed: 'clear' as const,
            sendKey: buildSendKey(key, 'clear', fault.since),
          },
        },
      };
    })
    .with({ to: 'gone' }, () => ({ ...reported, faults: others }))
    .with({ to: 'dropped' }, () => ({ ...reported, faults: others }))
    .with({ to: 'rekeyed' }, () => {
      const fault = requireHeld(held);

      invariant(fault.sendKey !== null, `fault ${key} owes no send to rekey`);

      return {
        ...reported,
        faults: {
          ...reported.faults,
          [key]: { ...fault, sendKey: buildNextSendKey(fault.sendKey) },
        },
      };
    })
    .exhaustive();
}

// A notice has phases of its own, because it owes stu one message and never a recovery: an open
// notice can only be dropped, and an open fault can only be cleared.
type MovePhase = FaultPhase | 'notice opening' | 'notice open';

function getMovePhase(fault: ReportedFault | undefined): MovePhase {
  const phase = getFaultPhase(fault);

  return fault?.isNotice === true
    ? match(phase)
        .with('opening', () => 'notice opening' as const)
        .with('open', () => 'notice open' as const)
        .with('clearing', 'gone', () => phase)
        .exhaustive()
    : phase;
}

const FAULT_MOVES: Readonly<Record<MovePhase, readonly FaultMove['to'][]>> = {
  gone: ['opening'],
  opening: ['open', 'rekeyed'],
  open: ['clearing'],
  clearing: ['gone', 'rekeyed'],
  'notice opening': ['open', 'rekeyed'],
  'notice open': ['dropped'],
};

function canMoveFault(from: MovePhase, to: FaultMove['to']): boolean {
  return FAULT_MOVES[from].includes(to);
}

// The first batch keeps the check's own key, as a single message has.
function formatNoticeBatch(opening: Extract<FaultMove, { to: 'opening' }>): string {
  return opening.batch === undefined || opening.batch === 0
    ? opening.check
    : `${opening.check}#${String(opening.batch)}`;
}

function requireHeld(fault: ReportedFault | undefined): ReportedFault {
  invariant(fault !== undefined, 'a held fault moves only from a held entry');

  return fault;
}
