import { createHash } from 'node:crypto';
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
import { formatSummaryMessages } from './run/format-summary-messages.ts';
import type { SummaryPart } from './run/format-summary-messages.ts';
import { isDue } from './run/is-due.ts';
import { pickChanges } from './run/pick-changes.ts';
import type { CheckOutcome, RunFindings } from './run/pick-changes.ts';
import { pickReportedBlinds } from './run/pick-reported-blinds.ts';
import { pickSendStep } from './run/pick-send-step.ts';
import type { SendStep } from './run/pick-send-step.ts';
import { pickSummaryRunSends } from './run/pick-summary-run-sends.ts';
import type { RunSend } from './run/pick-summary-run-sends.ts';
import { pickSummaryState } from './run/pick-summary-state.ts';
import { pickSummaryStep } from './run/pick-summary-step.ts';
import { collectOwedSendKeys } from './state/collect-owed-send-keys.ts';
import { moveSilence } from './state/move-silence.ts';
import { pickLastSeen } from './state/pick-last-seen.ts';
import { requireSummaryKey } from './state/require-summary-key.ts';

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

  if (silentSince !== null) {
    await writeChanges(run, ledger, pickSummaryState(run.state, findings, silentSince));

    for (const send of pickSummaryRunSends(ledger.state)) {
      await writeOwedMessage(run, ledger, buildRunSend(ledger.state, send));
    }

    return ledger;
  }

  for (const sendKey of collectOwedSendKeys(run.state)) {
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

async function writeChanges(run: WatchRun, ledger: Ledger, next: Reported): Promise<void> {
  if (JSON.stringify(next) !== JSON.stringify(ledger.state)) {
    ledger.state = next;

    await run.writeReported(next);
  }
}

interface OwedSend {
  // names the send when it fails
  readonly key: string;

  // one or more, sent in order; the send counts as taken once atc takes each
  readonly buildMessages: (reported: Reported) => OwedMessage[];

  // the file after atc took the messages with these keys, whatever the send came to
  readonly noteTaken: (reported: Reported, takenKeys: readonly string[]) => Reported;
  readonly pickStep: (reported: Reported, outcome: SendOutcome, triesLeft: number) => SendStep;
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
  const round = await sendInOrder(run.notifier, owed.buildMessages(ledger.state));

  const outcome = round.outcome;

  await writeChanges(run, ledger, owed.noteTaken(ledger.state, round.takenKeys));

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

interface SendRound {
  readonly outcome: SendOutcome;
  readonly takenKeys: readonly string[];
}

// The first outcome that atc didn't take, which ends the send, or sent once atc takes each message,
// with the keys of the messages atc took before it.
async function sendInOrder(
  notifier: Notifier,
  messages: readonly OwedMessage[],
): Promise<SendRound> {
  const takenKeys: string[] = [];

  for (const message of messages) {
    const outcome = await notifier.send(message);

    if (outcome.kind !== 'sent') {
      return { outcome, takenKeys };
    }

    takenKeys.push(message.idempotencyKey);
  }

  return { outcome: { kind: 'sent' }, takenKeys };
}

const SUMMARY: OwedSend = {
  key: 'summary',

  // A summary of one part keeps the summary's key. Each part of a longer one takes a key from it and
  // a hash of its text, so a part whose faults changed since atc took it goes out again, and a run
  // sends only the parts atc hasn't taken.
  buildMessages: (reported) => {
    const summary = requireSummaryKey(reported.silence);

    const owed = buildSummaryMessages(reported).filter(
      (part) => !summary.partsTaken.includes(part.idempotencyKey),
    );

    // Faults that keep changing would otherwise use up each run's send window before the parts with
    // faults stu hasn't heard of.
    return [...owed.filter((part) => !part.isTold), ...owed.filter((part) => part.isTold)].map(
      (part) => ({ text: part.text, idempotencyKey: part.idempotencyKey }),
    );
  },
  noteTaken: (reported, takenKeys) => {
    if (takenKeys.length === 0) {
      return reported;
    }

    const summary = requireSummaryKey(reported.silence);

    const told = buildSummaryMessages(reported)
      .filter((part) => takenKeys.includes(part.idempotencyKey))
      .flatMap((part) => part.faultKeys);

    const stillOpen = summary.faultsTold.filter(
      (key) => !told.includes(key) && findOwn(reported.faults, key) !== undefined,
    );

    return {
      ...reported,
      silence: {
        since: summary.since,
        sendKey: summary.sendKey,
        partsTaken: [...summary.partsTaken, ...takenKeys],
        faultsTold: [...stillOpen, ...told],
      },
    };
  },
  pickStep: pickSummaryStep,
};

function buildRunSend(reported: Reported, send: RunSend): OwedSend {
  return match(send)
    .with({ kind: 'summary' }, () => SUMMARY)
    .with({ kind: 'owed' }, (owed) => buildFaultSend(reported, owed.sendKey))
    .exhaustive();
}

interface SummaryMessage extends OwedMessage, SummaryPart {}

function buildSummaryMessages(reported: Reported): SummaryMessage[] {
  const summary = requireSummaryKey(reported.silence);
  const parts = formatSummaryMessages(reported, summary.since, summary.faultsTold);

  return parts.map((part) => ({
    text: part.text,
    faultKeys: part.faultKeys,
    isTold: part.isTold,
    idempotencyKey: parts.length === 1 ? summary.sendKey : buildPartKey(summary.sendKey, part.text),
  }));
}

function buildPartKey(sendKey: string, text: string): string {
  return `${sendKey}/${createHash('sha256').update(text).digest('hex').slice(0, 16)}`;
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
    buildMessages: (current) => {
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

      return [{ text, idempotencyKey: first.sendKey }];
    },
    noteTaken: (current) => current,
    pickStep: (current, outcome, triesLeft) => pickSendStep(current, keys, outcome, triesLeft),
  };
}
