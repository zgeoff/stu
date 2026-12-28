import type {
  CheckConfig,
  KindContext,
  KindTable,
  Notifier,
  OwedMessage,
  Reported,
  SendOutcome,
} from '@stu/model';
import invariant from 'tiny-invariant';
import { P, match } from 'ts-pattern';
import { z } from 'zod';
import { findOwn } from './find-own.ts';
import { findLongSilence } from './run/find-long-silence.ts';
import { formatFaultMessage } from './run/format-fault-message.ts';
import { formatNoticeMessage } from './run/format-notice-message.ts';
import { isDue } from './run/is-due.ts';
import { pickChanges } from './run/pick-changes.ts';
import type { CheckOutcome, RunFindings } from './run/pick-changes.ts';
import { pickReportedBlinds } from './run/pick-reported-blinds.ts';
import { pickSendStep } from './run/pick-send-step.ts';
import type { SendStep } from './run/pick-send-step.ts';
import { pickSummaryPart } from './run/pick-summary-part.ts';
import { pickSummaryState } from './run/pick-summary-state.ts';
import { pickSummaryStep } from './run/pick-summary-step.ts';
import { collectOwedSendKeys } from './state/collect-owed-send-keys.ts';
import { moveSilence } from './state/move-silence.ts';
import { pickLastSeen } from './state/pick-last-seen.ts';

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

  const ranOutcomes = await Promise.all(
    due.map((check) => runCheck(check, run.kinds, buildKindContext(run, check.id))),
  );

  const checkIDs = collectCheckIDs(run);
  const outcomes = pickReportedBlinds(ranOutcomes, run.state, checkIDs);
  const ledger: Ledger = { state: run.state, sent: 0, failures: [] };
  const findings: RunFindings = { outcomes, checkIDs, at: formatRunTime(run) };
  const silentSince = findLongSilence(run.state, run.checks, run.at.epochMilliseconds);

  const triedKeys =
    silentSince === null ? [] : await runSummary(run, ledger, findings, silentSince);

  // a recovery waits for the whole summary, so it never reaches stu before the part that lists its
  // fault as broken
  if (isSummaryOwed(ledger.state)) {
    return ledger;
  }

  for (const sendKey of collectOwedSendKeys(ledger.state).filter(
    (owed) => !triedKeys.includes(owed),
  )) {
    await writeOwedMessage(run, ledger, buildFaultSend(ledger.state, sendKey));
  }

  const stillOwed = collectOwedSendKeys(ledger.state);
  const next = pickChanges(ledger.state, findings);

  await writeChanges(run, ledger, next);

  for (const sendKey of collectOwedSendKeys(next).filter((owed) => !stillOwed.includes(owed))) {
    await writeOwedMessage(run, ledger, buildFaultSend(ledger.state, sendKey));
  }

  return ledger;
}

async function runCheck(
  check: CheckConfig,
  kinds: KindTable,
  context: KindContext,
): Promise<CheckOutcome> {
  const { id, kind: kindName, everyMin: _, ...params } = check;
  const kind = findOwn(kinds, kindName);

  if (kind === undefined) {
    return { kind: 'threw', check: id, reason: `no kind named ${kindName}` };
  }

  try {
    const result = await kind(params, context);

    return match(result)
      .returnType<CheckOutcome>()
      .with({ isBlind: true }, (blind) => ({ kind: 'blind', check: id, cause: blind.cause }))
      .with(P.array(), (faults) => ({
        kind: 'ran',
        check: id,
        faults: faults.map((fault) =>
          'line' in fault ? { ...fault, line: clipLine(fault.line) } : fault,
        ),
      }))
      .exhaustive();
  } catch (error) {
    return { kind: 'threw', check: id, reason: formatReason(error) };
  }
}

// atc refuses a request past a mebibyte, and a message it refuses stays owed forever, so the engine
// cuts each line a kind returns. A control character or a lone surrogate takes six bytes in JSON, so
// each becomes one that takes at most three, and fifty notices of this size fit in one message.
const LINE_MAX_CHARS = 4000;

function clipLine(line: string): string {
  const plain = line.toWellFormed().replaceAll(/\p{Cc}/gu, ' ');

  return plain.length > LINE_MAX_CHARS ? `${plain.slice(0, LINE_MAX_CHARS)} [cut]` : plain;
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

function buildKindContext(run: WatchRun, checkID: string): KindContext {
  const lastSeen = pickLastSeen(run.state, checkID);

  return { at: run.at, lastSeenAt: lastSeen === null ? null : Temporal.Instant.from(lastSeen) };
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

function formatRunTime(run: WatchRun): string {
  return run.at.toString({ smallestUnit: 'millisecond' });
}

interface OwedSend {
  // names the send when it fails
  readonly key: string;

  readonly buildMessage: (reported: Reported) => OwedMessage;
  readonly pickStep: (reported: Reported, outcome: SendOutcome, triesLeft: number) => SendStep;
}

const SUMMARY: OwedSend = {
  key: 'summary',
  buildMessage: (reported) => {
    const pending = reported.silence?.pending;

    invariant(pending !== undefined, 'the summary has no part to send');

    return { text: pending.text, idempotencyKey: pending.sendKey };
  },
  pickStep: pickSummaryStep,
};

// Sends each owed notice, then the summary part by part until atc doesn't take one. Notices go first,
// so a summary of many parts can't use up the run's send window before them. Resolves the keys of the
// notices still owed, which it tried already.
async function runSummary(
  run: WatchRun,
  ledger: Ledger,
  findings: RunFindings,
  silentSince: string,
): Promise<string[]> {
  await writeChanges(run, ledger, pickSummaryState(ledger.state, findings, silentSince));

  for (const sendKey of collectOwedSendKeys(ledger.state, ['open'])) {
    await writeOwedMessage(run, ledger, buildFaultSend(ledger.state, sendKey));
  }

  const triedKeys = collectOwedSendKeys(ledger.state, ['open']);

  while (isSummaryOwed(ledger.state)) {
    await writeChanges(run, ledger, pickSummaryPart(ledger.state, formatRunTime(run)));
    await writeOwedMessage(run, ledger, SUMMARY);

    if (ledger.state.silence?.pending !== undefined) {
      break;
    }
  }

  return triedKeys;
}

async function writeChanges(run: WatchRun, ledger: Ledger, next: Reported): Promise<void> {
  if (JSON.stringify(next) !== JSON.stringify(ledger.state)) {
    ledger.state = next;

    await run.writeReported(next);
  }
}

const MAX_TRIES = 2;

// A new send key is saved before the send that uses it, so a lost reply to that send replays on the
// next run.
async function writeOwedMessage(
  run: WatchRun,
  ledger: Ledger,
  owed: OwedSend,
  triesLeft = MAX_TRIES,
): Promise<void> {
  const outcome = await run.notifier.send(owed.buildMessage(ledger.state));

  await match(owed.pickStep(ledger.state, outcome, triesLeft))
    .with({ kind: 'sent' }, async (sent) => {
      ledger.sent += 1;

      await writeChanges(run, ledger, moveSilence(sent.state, 'taken', formatRunTime(run)));
    })
    .with({ kind: 'failed' }, async (failed) => {
      ledger.failures.push({ key: owed.key, reason: failed.reason });

      await writeChanges(run, ledger, moveSilence(ledger.state, 'failed', formatRunTime(run)));
    })
    .with({ kind: 'resend' }, async (resend) => {
      await writeChanges(run, ledger, resend.state);
      await writeOwedMessage(run, ledger, owed, triesLeft - 1);
    })
    .with({ kind: 'gave-up' }, async (gaveUp) => {
      ledger.failures.push({ key: owed.key, reason: gaveUp.reason });

      await writeChanges(run, ledger, moveSilence(gaveUp.state, 'failed', formatRunTime(run)));
    })
    .exhaustive();
}

// The faults that share a send key share its message, such as the notices a check opened in one
// run. A rekey moves each of them to the same next key.
function buildFaultSend(reported: Reported, sendKey: string): OwedSend {
  const keys = Object.entries(reported.faults)
    .filter(([, fault]) => fault.sendKey === sendKey)
    .map(([key]) => key);

  const [firstKey] = keys;

  invariant(firstKey !== undefined, `no fault owes ${sendKey}`);

  return {
    key: firstKey,
    buildMessage: (current) => {
      const faults = keys.map((key) => findOwn(current.faults, key));
      const [first] = faults;

      invariant(first !== undefined && first.sendKey !== null, `fault ${firstKey} owes no send`);

      const text =
        first.isNotice === true
          ? formatNoticeMessage(
              first.check,
              faults.flatMap((fault) => (fault === undefined ? [] : [fault.line])),
            )
          : formatFaultMessage(firstKey, first);

      return { text, idempotencyKey: first.sendKey };
    },
    pickStep: (current, outcome, triesLeft) => pickSendStep(current, keys, outcome, triesLeft),
  };
}

function isSummaryOwed(reported: Reported): boolean {
  return reported.silence !== undefined && reported.silence.sendKey !== null;
}
