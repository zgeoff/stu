import type { Fault, Reported, UnseenFault } from '@stu/model';
import { P, match } from 'ts-pattern';
import { findOwn } from '../find-own.ts';
import { getFaultPhase } from '../state/get-fault-phase.ts';
import { moveFault } from '../state/move-fault.ts';
import { pickLastSeen } from '../state/pick-last-seen.ts';
import { pickMessageBatches } from './pick-message-batches.ts';

// What a due check came to on this run. A check that wasn't due has no outcome.
export type CheckOutcome =
  | {
      readonly kind: 'ran';
      readonly check: string;
      readonly faults: readonly (Fault | UnseenFault)[];
    }
  | { readonly kind: 'threw'; readonly check: string; readonly reason: string }

  // the check can't look, and another check tells stu why, under the fault key the cause names
  | {
      readonly kind: 'blind';
      readonly check: string;
      readonly cause: { readonly key: string; readonly reason: string };
    };

export interface RunFindings {
  readonly outcomes: readonly CheckOutcome[];

  // the ids of every check in the config, due or not
  readonly checkIDs: readonly string[];

  // ISO time of the run
  readonly at: string;
}

// The next reported file, from the faults each due check saw. A key that still owes a send is
// left as it is, so its owed message settles before anything new is decided for it.
export function pickChanges(reported: Reported, findings: RunFindings): Reported {
  const ran = findings.outcomes.reduce(
    (next, outcome) => pickCheckChanges(next, outcome, findings.at),
    pickLastRun(reported, findings),
  );

  return Object.entries(ran.faults)
    .filter(([, fault]) => !findings.checkIDs.includes(fault.check))
    .reduce((next, [key]) => pickClearIfOpen(next, key), ran);
}

function pickCheckChanges(reported: Reported, outcome: CheckOutcome, at: string): Reported {
  return match(outcome)
    .with({ kind: 'ran' }, (ran) => pickRanChanges(reported, ran, at))
    .with({ kind: 'threw' }, (threw) =>
      findOwn(reported.faults, threw.check) === undefined
        ? moveFault(reported, threw.check, {
            to: 'opening',
            check: threw.check,
            line: `cannot run: ${threw.reason}`,
            since: at,
          })
        : reported,
    )
    .with({ kind: 'blind' }, () => reported)
    .exhaustive();
}

function pickRanChanges(
  reported: Reported,
  ran: Extract<CheckOutcome, { kind: 'ran' }>,
  at: string,
): Reported {
  const seen = new Map<string, Fault>();
  const unseen = new Set<string>();

  for (const fault of ran.faults) {
    const key = `${ran.check}:${fault.key}`;

    match(fault)
      .with({ isUnseen: true }, () => {
        unseen.add(key);
      })
      .with({ line: P.string }, (visible) => {
        if (!seen.has(key)) {
          seen.set(key, visible);
        }
      })
      .exhaustive();
  }

  const cleared = Object.entries(reported.faults)
    .filter(([key, fault]) => fault.check === ran.check && !seen.has(key) && !unseen.has(key))
    .reduce((next, [key]) => pickClearIfOpen(next, key), reported);

  const opened = [...seen].filter(([key]) => findOwn(cleared.faults, key) === undefined);

  const batches = pickMessageBatches(
    opened.flatMap(([, fault]) => (fault.isNotice === true ? [fault.line] : [])),
  );

  return opened.reduce(
    (next, [key, fault]) =>
      moveFault(next, key, {
        to: 'opening',
        check: ran.check,
        line: fault.line,
        since: at,
        ...(fault.isNotice === true ? { isNotice: true, batch: batches.shift() ?? 0 } : {}),
      }),
    cleared,
  );
}

// A fault whose open stu may not have yet keeps owing it: its recovery waits for atc to take the
// open, because the open may have reached stu with its reply lost. A notice owes no recovery.
function pickClearIfOpen(reported: Reported, key: string): Reported {
  const fault = findOwn(reported.faults, key);

  return match(getFaultPhase(fault))
    .with('open', () =>
      moveFault(reported, key, { to: fault?.isNotice === true ? 'dropped' : 'clearing' }),
    )
    .with('opening', 'clearing', 'gone', () => reported)
    .exhaustive();
}

function pickLastRun(reported: Reported, findings: RunFindings): Reported {
  const kept = Object.entries(reported.lastRun).filter(([check]) =>
    findings.checkIDs.includes(check),
  );

  const ranNow = findings.outcomes.map((outcome) => [outcome.check, findings.at] as const);

  const lastSeen = Object.fromEntries([
    ...Object.entries(reported.lastSeen ?? {}).filter(
      ([check]) =>
        findings.checkIDs.includes(check) &&
        !findings.outcomes.some((outcome) => outcome.check === check),
    ),

    // a check that runs and can't look keeps the time it last could
    ...findings.outcomes.flatMap((outcome) => {
      const held = outcome.kind === 'ran' ? findings.at : pickLastSeen(reported, outcome.check);

      return held === null ? [] : [[outcome.check, held] as const];
    }),
  ]);

  const { lastSeen: _, ...rest } = reported;

  return {
    ...rest,
    lastRun: Object.fromEntries([...kept, ...ranNow]),
    ...(Object.keys(lastSeen).length === 0 ? {} : { lastSeen }),
  };
}
