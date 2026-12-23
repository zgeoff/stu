import { createHash } from 'node:crypto';
import { runWatch } from '@stu/faults';
import type { WatchResult } from '@stu/faults';
import type { Fault, KindTable, Notifier, Reported, SecretsPort } from '@stu/model';
import { toSettledResult } from '@zgeoff/std';
import type { Clock } from '@zgeoff/std';
import { buildSecretKinds } from './build-secret-kinds.ts';
import { readUsableConfig } from './config/read-usable-config.ts';
import type { ConfigSource } from './config/read-usable-config.ts';
import { createTimedNotifier } from './create-timed-notifier.ts';
import { makeTimedKind } from './make-timed-kind.ts';

export interface WatchOnce extends ConfigSource {
  readonly kinds: KindTable;
  readonly at: Temporal.Instant;
  readonly secrets: SecretsPort;
  readonly clock: Pick<Clock, 'now' | 'sleep'>;
  readonly readReported: (statePath: string) => Promise<Reported>;
  readonly writeReported: (statePath: string, next: Reported) => Promise<void>;
  readonly moveReportedAside: (statePath: string) => Promise<string>;
}

export interface WatchOnceResult extends WatchResult {
  // what is wrong with the watcher's own files, one line each
  readonly problems: readonly string[];
}

// A check that runs longer than this opens its cannot-run fault, well inside the service's own
// time limit, so a hung probe still lets the run send and exit.
const CHECK_TIMEOUT_MS = 30_000;

// No send starts 35 seconds into the run, and a send still running at 45 seconds is cut, so a hung
// atc leaves the service's 50-second limit room to save what the run found, which it saves after it
// resends what earlier runs owe.
const SEND_WINDOW_MS = 35_000;
const SENDS_END_MS = 45_000;

// The check that holds the faults of the watcher's own files. A check id in the config holds no '.',
// so none can take this one.
const OWN_CHECK = 'stu-watch.self';

export async function runWatchOnce(watch: WatchOnce): Promise<WatchOnceResult> {
  const config = await readUsableConfig(watch);
  const reported = await readUsableReported(watch, config.statePath);

  const ownFaults = [...config.faults, ...reported.faults];

  // The timeout wraps the secret reads, so a hung op read opens the check's cannot-run fault too.
  const kinds = buildSecretKinds(watch.kinds, watch.secrets);

  const notifier = createTimedNotifier(config.notifier, {
    sendUntilMs: watch.at.epochMilliseconds + SEND_WINDOW_MS,
    sendsEndMs: watch.at.epochMilliseconds + SENDS_END_MS,
    clock: watch.clock,
  });

  const run = runWatch({
    checks: [...(config.checks ?? []), { id: OWN_CHECK, kind: OWN_CHECK }],
    isEveryCheckListed: config.checks !== null,
    kinds: {
      ...Object.fromEntries(
        Object.entries(kinds).map(([name, kind]) => [
          name,
          makeTimedKind(kind, CHECK_TIMEOUT_MS, watch.clock),
        ]),
      ),
      [OWN_CHECK]: () => Promise.resolve(ownFaults),
    },
    state: reported.state,
    at: watch.at,
    notifier,
    writeReported: async (next) => {
      const write = await toSettledResult(watch.writeReported(config.statePath, next));

      if (write.status === 'rejected') {
        throw new ReportedWriteError(write.reason);
      }
    },
  });

  const settled = await toSettledResult(run);

  if (settled.status === 'rejected') {
    if (settled.reason instanceof ReportedWriteError) {
      await writeUnsavedMessage(notifier, reported.state, settled.reason);
    }

    throw settled.reason;
  }

  return { ...settled.value, problems: ownFaults.map((fault) => fault.line) };
}

interface UsableReported {
  readonly state: Reported;
  readonly faults: readonly Fault[];
}

async function readUsableReported(watch: WatchOnce, statePath: string): Promise<UsableReported> {
  const read = await toSettledResult(watch.readReported(statePath));

  if (read.status === 'fulfilled') {
    return { state: read.value, faults: [] };
  }

  // when the file can't move, the run's first save replaces it, or fails and tells stu
  const aside = await toSettledResult(watch.moveReportedAside(statePath));

  const kept = aside.status === 'fulfilled' ? `, and kept the old one at ${aside.value}` : '';

  return {
    state: { faults: {}, lastRun: {} },
    faults: [
      {
        key: 'reported-file',
        line: `the watcher could not read what it had told stu, so it started a new file${kept}. It sends every fault that is still open again, and no recovery for one that ended before this run`,
      },
    ],
  };
}

class ReportedWriteError extends Error {
  // the system's code, such as ENOSPC: the message names a temp file that changes on every run
  readonly code: string;

  constructor(cause: unknown) {
    super('the reported file cannot be saved', { cause });

    this.name = 'ReportedWriteError';
    this.code = cause instanceof Error && 'code' in cause ? String(cause.code) : 'the write failed';
  }
}

// The one message sent with no saved key, because nothing can be saved. Its key comes from the state
// on file, which stays the same while saves fail, so atc runs the message once and not every minute.
async function writeUnsavedMessage(
  notifier: Notifier,
  state: Reported,
  error: ReportedWriteError,
): Promise<void> {
  const text = `FAULT ${OWN_CHECK}:save: the watcher cannot save its reported file (${error.code}), so it reports nothing new until it can. No recovery message follows this one`;

  const hash = createHash('sha256')
    .update(`${text}\n${JSON.stringify(state)}`)
    .digest('hex');

  const idempotencyKey = `stu-watch:${hash.slice(0, 32)}`;

  const sent = await notifier.send({ text, idempotencyKey });

  // atc never runs the first key now, on this run or a later one, so each run moves on to the second
  if (sent.kind === 'rekey') {
    await notifier.send({ text, idempotencyKey: `${idempotencyKey}:2` });
  }
}
