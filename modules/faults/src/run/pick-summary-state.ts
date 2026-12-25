import type { Reported } from '@stu/model';
import { match } from 'ts-pattern';
import { findOwn } from '../find-own.ts';
import { buildSendKey } from '../state/build-send-key.ts';
import { getFaultPhase } from '../state/get-fault-phase.ts';
import { moveFault } from '../state/move-fault.ts';
import { pickChanges } from './pick-changes.ts';
import type { RunFindings } from './pick-changes.ts';

// The reported file after a long silence. It holds only what is broken now, and owes stu one summary
// in place of each message owed. Without a message owed or a change, it owes nothing.
export function pickSummaryState(
  reported: Reported,
  findings: RunFindings,
  since: string,
): Reported {
  const next = pickChanges(dropOwedMessages(reported), findings);

  if (reported.silence === undefined && !isAnyOwed(reported) && !isAnyOwed(next)) {
    return next;
  }

  return {
    ...pickLatestLines(dropOwedMessages(next), findings),
    silence: {
      since,
      sendKey: reported.silence?.sendKey ?? buildSendKey('stu-watch', 'summary', findings.at),
      ...(reported.silence?.partsTaken === undefined
        ? {}
        : { partsTaken: reported.silence.partsTaken }),
    },
  };
}

// The summary tells stu of each open fault, and that every other fault is gone. A notice keeps its
// message owed, because the summary leaves notices out.
function dropOwedMessages(reported: Reported): Reported {
  return Object.entries(reported.faults).reduce(
    (next, [key, fault]) =>
      fault.isNotice === true
        ? next
        : match(getFaultPhase(fault))
            .with('opening', () => moveFault(next, key, { to: 'open' }))
            .with('clearing', () => moveFault(next, key, { to: 'gone' }))
            .with('open', 'gone', () => next)
            .exhaustive(),
    reported,
  );
}

function isAnyOwed(reported: Reported): boolean {
  return Object.values(reported.faults).some(
    (fault) => fault.owed !== null && fault.isNotice !== true,
  );
}

// A fault keeps the line it opened with, which can be weeks old by now. A notice keeps its line, because
// its owed message goes out under its first send key, and atc refuses a changed message under a key it
// has run.
function pickLatestLines(reported: Reported, findings: RunFindings): Reported {
  const seen = pickChanges({ faults: {}, lastRun: {} }, findings);

  return {
    ...reported,
    faults: Object.fromEntries(
      Object.entries(reported.faults).map(([key, fault]) => [
        key,
        fault.isNotice === true
          ? fault
          : { ...fault, line: findOwn(seen.faults, key)?.line ?? fault.line },
      ]),
    ),
  };
}
