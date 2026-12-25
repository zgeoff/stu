import type { Reported } from '@stu/model';
import { P, match } from 'ts-pattern';
import { getFaultPhase } from '../state/get-fault-phase.ts';
import type { CheckOutcome } from './pick-changes.ts';

// A blind run keeps its check's faults only while another check tells stu the cause: one that
// returned the cause's fault key on this run, or one still in the config that wasn't due and holds
// it open. Otherwise the blind run counts as a throw with the cause's reason.
export function pickReportedBlinds(
  outcomes: readonly CheckOutcome[],
  reported: Reported,
  checkIDs: readonly string[],
): CheckOutcome[] {
  const ranChecks = new Set(outcomes.map((outcome) => outcome.check));
  const configured = new Set(checkIDs);

  return outcomes.map((outcome) =>
    match(outcome)
      .returnType<CheckOutcome>()
      .with({ kind: 'blind' }, (blind) =>
        isCauseReported(blind, outcomes, reported, { ranChecks, configured })
          ? blind
          : { kind: 'threw', check: blind.check, reason: blind.cause.reason },
      )
      .with({ kind: P.union('ran', 'threw') }, () => outcome)
      .exhaustive(),
  );
}

interface ConfiguredChecks {
  readonly ranChecks: ReadonlySet<string>;

  // the checks still in the config
  readonly configured: ReadonlySet<string>;
}

function isCauseReported(
  blind: Extract<CheckOutcome, { kind: 'blind' }>,
  outcomes: readonly CheckOutcome[],
  reported: Reported,
  checks: ConfiguredChecks,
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
      checks.configured.has(fault.check) &&
      !checks.ranChecks.has(fault.check) &&
      key === `${fault.check}:${blind.cause.key}` &&
      isHeldOpen(fault),
  );

  return isReturned || isHeld;
}

function isHeldOpen(fault: Reported['faults'][string]): boolean {
  return match(getFaultPhase(fault))
    .with('opening', 'open', () => true)
    .with('clearing', 'gone', () => false)
    .exhaustive();
}
