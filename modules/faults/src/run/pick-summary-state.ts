import type { Reported } from '@stu/model';
import { match } from 'ts-pattern';
import { findOwn } from '../find-own.ts';
import { buildSendKey } from '../state/build-send-key.ts';
import { getFaultPhase } from '../state/get-fault-phase.ts';
import { moveFault } from '../state/move-fault.ts';
import { pickChanges } from './pick-changes.ts';
import type { RunFindings } from './pick-changes.ts';

// The reported file after a long silence. It holds what is broken now, and owes stu one summary in
// place of each message owed. A fault a part of the summary already lists owes its recovery as usual
// when it clears. Without a message owed or a change, the file owes nothing.
export function pickSummaryState(
  reported: Reported,
  findings: RunFindings,
  since: string,
): Reported {
  const listed = (reported.silence?.faultsTold ?? []).filter(
    (key) => findOwn(reported.faults, key) !== undefined,
  );

  const told = [...listed, ...(reported.silence?.pending?.faults ?? [])];
  const next = pickChanges(dropOwedMessages(reported, told), findings);

  if (reported.silence === undefined && !isAnyOwed(reported) && !isAnyOwed(next)) {
    return next;
  }

  return {
    ...pickLatestLines(dropOwedMessages(next, told), findings),
    silence: {
      ...reported.silence,
      since,
      faultsTold: listed,
      ...(isFromEarlierVersion(reported) ? { partsTaken: [] } : {}),
      sendKey: reported.silence?.sendKey ?? buildSendKey('stu-watch', 'summary', findings.at),
    },
  };
}

// The summary tells stu of each open fault it hasn't listed, and that every fault it never lists is
// gone. A notice keeps its message owed, because the summary leaves notices out.
function dropOwedMessages(reported: Reported, told: readonly string[]): Reported {
  return Object.entries(reported.faults).reduce(
    (next, [key, fault]) =>
      fault.isNotice === true || told.includes(key)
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

// A fault keeps the line it opened with, which can be weeks old by now. A notice and an owed
// recovery keep their line, because an owed message goes out under its first send key, and atc refuses
// a changed message under a key it has run.
function pickLatestLines(reported: Reported, findings: RunFindings): Reported {
  const seen = pickChanges({ faults: {}, lastRun: {} }, findings);

  return {
    ...reported,
    faults: Object.fromEntries(
      Object.entries(reported.faults).map(([key, fault]) => [
        key,
        fault.isNotice === true || fault.owed !== null
          ? fault
          : { ...fault, line: findOwn(seen.faults, key)?.line ?? fault.line },
      ]),
    ),
  };
}

// An earlier version kept no list of the faults told until atc took a part.
function isFromEarlierVersion(reported: Reported): boolean {
  const silence = reported.silence;

  return silence !== undefined && silence.sendKey !== null && silence.faultsTold === undefined;
}
