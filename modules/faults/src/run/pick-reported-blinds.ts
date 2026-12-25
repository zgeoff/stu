import type { Reported } from '@stu/model';
import { P, match } from 'ts-pattern';
import type { CheckOutcome } from './pick-changes.ts';

// A blind run keeps its check's faults only while another check tells stu the cause: one that
// returned the cause's fault key on this run, or one that wasn't due and holds it open. Otherwise
// nothing tells stu, so the blind run counts as a throw with the cause's reason.
export function pickReportedBlinds(
  outcomes: readonly CheckOutcome[],
  reported: Reported,
): CheckOutcome[] {
  const ranChecks = new Set(outcomes.map((outcome) => outcome.check));

  return outcomes.map((outcome) =>
    match(outcome)
      .returnType<CheckOutcome>()
      .with({ kind: 'blind' }, (blind) =>
        isCauseReported(blind, outcomes, reported, ranChecks)
          ? blind
          : { kind: 'threw', check: blind.check, reason: blind.cause.reason },
      )
      .with({ kind: P.union('ran', 'threw') }, () => outcome)
      .exhaustive(),
  );
}

function isCauseReported(
  blind: Extract<CheckOutcome, { kind: 'blind' }>,
  outcomes: readonly CheckOutcome[],
  reported: Reported,
  ranChecks: ReadonlySet<string>,
): boolean {
  const isReturned = outcomes.some(
    (outcome) =>
      outcome.kind === 'ran' &&
      outcome.check !== blind.check &&
      outcome.faults.some((fault) => fault.key === blind.cause.key && 'line' in fault),
  );

  const isHeld = Object.entries(reported.faults).some(
    ([key, fault]) =>
      fault.check !== blind.check &&
      !ranChecks.has(fault.check) &&
      key === `${fault.check}:${blind.cause.key}`,
  );

  return isReturned || isHeld;
}
