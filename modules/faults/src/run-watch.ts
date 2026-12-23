import type { CheckConfig, KindTable, Notifier, Reported } from '@stu/model';
import invariant from 'tiny-invariant';
import { match } from 'ts-pattern';
import { z } from 'zod';
import { findOwn } from './find-own.ts';
import { formatFaultMessage } from './run/format-fault-message.ts';
import { isDue } from './run/is-due.ts';
import { pickChanges } from './run/pick-changes.ts';
import type { CheckOutcome } from './run/pick-changes.ts';
import { pickSendStep } from './run/pick-send-step.ts';

export interface WatchRun {
  readonly checks: readonly CheckConfig[];

  // false: `checks` leaves out checks the config may still hold, so the run clears no fault of a check
  // it doesn't list
  readonly isEveryCheckListed: boolean;
  readonly kinds: KindTable;
  readonly state: Reported;
  readonly at: Temporal.Instant;
  readonly notifier: Notifier;
  readonly writeReported: (next: Reported) => Promise<void>;
}

export interface SendFailure {
  readonly key: string;
  readonly reason: string;
}

export interface WatchResult {
  readonly state: Reported;
  readonly sent: number;
  readonly failures: readonly SendFailure[];
}

interface Ledger {
  state: Reported;
  sent: number;
  failures: SendFailure[];
}

export async function runWatch(run: WatchRun): Promise<WatchResult> {
  const due = run.checks.filter((check) =>
    isDue(check, findOwn(run.state.lastRun, check.id), run.at.epochMilliseconds),
  );

  const outcomes = await Promise.all(due.map((check) => runCheck(check, run.kinds)));

  const ledger: Ledger = { state: run.state, sent: 0, failures: [] };

  for (const key of collectOwedKeys(run.state)) {
    await writeOwedMessage(run, ledger, key);
  }

  const stillOwed = collectOwedKeys(ledger.state);

  const next = pickChanges(ledger.state, {
    outcomes,
    checkIDs: collectCheckIDs(run),
    at: run.at.toString({ smallestUnit: 'millisecond' }),
  });

  if (JSON.stringify(next) !== JSON.stringify(ledger.state)) {
    ledger.state = next;

    await run.writeReported(next);
  }

  for (const key of collectOwedKeys(next).filter((owed) => !stillOwed.includes(owed))) {
    await writeOwedMessage(run, ledger, key);
  }

  return ledger;
}

async function runCheck(check: CheckConfig, kinds: KindTable): Promise<CheckOutcome> {
  const { id, kind: kindName, everyMin: _, ...params } = check;
  const kind = findOwn(kinds, kindName);

  if (kind === undefined) {
    return { kind: 'threw', check: id, reason: `no kind named ${kindName}` };
  }

  try {
    const faults = await kind(params);

    return { kind: 'ran', check: id, faults };
  } catch (error) {
    return { kind: 'threw', check: id, reason: formatReason(error) };
  }
}

function formatReason(error: unknown): string {
  return (toErrorText(error).split('\n')[0] ?? '').slice(0, 200);
}

// A zod error's message is its issues as multi-line JSON, whose first line names nothing.
function toErrorText(error: unknown): string {
  if (error instanceof z.ZodError) {
    return error.issues
      .map((issue) => `${issue.path.join('.') || 'params'}: ${issue.message}`)
      .join('; ');
  }

  return error instanceof Error ? error.message : String(error);
}

function collectOwedKeys(reported: Reported): string[] {
  return Object.entries(reported.faults)
    .filter(([, fault]) => fault.owed !== null)
    .map(([key]) => key);
}

const MAX_TRIES = 2;

// A new send key is saved before the send that uses it, so a lost reply to that send replays on the
// next run.
async function writeOwedMessage(
  run: WatchRun,
  ledger: Ledger,
  key: string,
  triesLeft = MAX_TRIES,
): Promise<void> {
  const fault = findOwn(ledger.state.faults, key);

  invariant(fault !== undefined && fault.sendKey !== null, `fault ${key} owes no send`);

  const outcome = await run.notifier.send({
    text: formatFaultMessage(key, fault),
    idempotencyKey: fault.sendKey,
  });

  const step = pickSendStep(ledger.state, key, outcome, triesLeft);

  await match(step)
    .with({ kind: 'sent' }, async (sent) => {
      ledger.state = sent.state;
      ledger.sent += 1;

      await run.writeReported(sent.state);
    })
    .with({ kind: 'failed' }, (failed) => {
      ledger.failures.push({ key, reason: failed.reason });

      return Promise.resolve();
    })
    .with({ kind: 'resend' }, async (resend) => {
      ledger.state = resend.state;

      await run.writeReported(resend.state);

      await writeOwedMessage(run, ledger, key, triesLeft - 1);
    })
    .with({ kind: 'gave-up' }, async (gaveUp) => {
      ledger.state = gaveUp.state;

      ledger.failures.push({ key, reason: gaveUp.reason });

      await run.writeReported(gaveUp.state);
    })
    .exhaustive();
}

function collectCheckIDs(run: WatchRun): string[] {
  const listed = run.checks.map((check) => check.id);

  return run.isEveryCheckListed
    ? listed
    : [
        ...listed,
        ...Object.keys(run.state.lastRun),
        ...Object.values(run.state.faults).map((fault) => fault.check),
      ];
}
