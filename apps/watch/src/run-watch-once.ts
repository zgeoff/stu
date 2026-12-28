import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { runWatch } from '@stu/faults';
import type { WatchResult } from '@stu/faults';
import { toReportedFile } from '@stu/model';
import type { KindTable, Notifier, Reported, SecretsPort } from '@stu/model';
import { toSettledResult } from '@zgeoff/std';
import { withFileLock } from '@zgeoff/std/with-file-lock';
import { z } from 'zod';
import { buildSecretKinds } from './build-secret-kinds.ts';
import { readUsableConfig } from './config/read-usable-config.ts';
import type { ConfigSource, UsableConfig } from './config/read-usable-config.ts';
import { createTimedNotifier } from './create-timed-notifier.ts';
import { makeTimedKind } from './make-timed-kind.ts';
import { buildOwnChecks } from './own-files/build-own-checks.ts';
import { formatErrorCode } from './own-files/format-error-code.ts';
import { sendUnsavedMessage } from './own-files/send-unsaved-message.ts';
import type { OwnCheck } from './own-files/types.ts';

export interface WatchOnce extends ConfigSource {
  readonly kinds: KindTable;
  readonly at: Temporal.Instant;
  readonly secrets: SecretsPort;
  readonly readReported: (statePath: string) => Promise<Reported>;
  readonly writeReported: (statePath: string, next: Reported) => Promise<void>;
  readonly writeDamagedCopy: (statePath: string) => Promise<string>;
}

export interface WatchOnceResult extends WatchResult {
  // what is wrong with the watcher's own files, one line each
  readonly problems: readonly string[];
}

export async function runWatchOnce(watch: WatchOnce): Promise<WatchOnceResult> {
  const config = await readUsableConfig(watch);

  // The lock file sits beside the reported file, whose folder a first run may not have yet.
  await mkdir(dirname(config.statePath), { recursive: true });

  // A second run, such as one started by hand during a timer pass, would read the file the first is
  // about to replace, and could send stu what the first sends under other keys.
  const locked = await withFileLock(`${config.statePath}.lock`, async () => {
    const usable = await config.resolve();

    return runLockedWatch(watch, usable);
  });

  if (locked.kind === 'busy') {
    return {
      state: { faults: {}, lastRun: {} },
      sent: 0,
      failures: [],
      problems: ['another run of stu-watch holds the reported file, so this run checked nothing'],
    };
  }

  return locked.value;
}

// A check that runs longer than this opens its cannot-run fault, well inside the service's own
// time limit, so a hung probe still lets the run send and exit.
const CHECK_TIMEOUT_MS = 30_000;

// No send starts this far into the run, which leaves a hung atc's last send time to end.
const SEND_WINDOW_MS = 35_000;

// No send starts 35 seconds into the run, and a send still running at 45 seconds is cut, so a hung
// atc leaves the service's 50-second limit room to save what the run found, which it saves after it
// resends what earlier runs owe.
const SENDS_END_MS = 45_000;

async function runLockedWatch(watch: WatchOnce, config: UsableConfig): Promise<WatchOnceResult> {
  const sendsEndMs = watch.at.epochMilliseconds + SENDS_END_MS;

  // This notifier's window lasts as long as any send may run, so the ordinary sends can't use up the
  // time to say that nothing can be saved.
  const alarm = createTimedNotifier(config.notifier, {
    sendUntilMs: sendsEndMs,
    sendsEndMs,
    clock: watch.clock,
  });

  const reported = await readUsableReported(watch, config.statePath, alarm);

  const ownChecks = [...config.ownChecks, reported.ownCheck];
  const own = buildOwnChecks(ownChecks);

  // The timeout wraps the secret reads, so a hung op read opens the check's cannot-run fault too.
  const kinds = buildSecretKinds(watch.kinds, watch.secrets);

  const result = await runWatch({
    checks: [...(config.checks ?? []), ...own.checks],
    isEveryCheckListed: config.checks !== null,
    kinds: {
      ...Object.fromEntries(
        Object.entries(kinds).map(([name, kind]) => [
          name,
          makeTimedKind(kind, CHECK_TIMEOUT_MS, watch.clock),
        ]),
      ),
      ...own.kinds,
    },
    state: reported.state,
    at: watch.at,
    notifier: createTimedNotifier(config.notifier, {
      sendUntilMs: watch.at.epochMilliseconds + SEND_WINDOW_MS,
      sendsEndMs,
      clock: watch.clock,
    }),
    writeReported: makeReportedWriter(watch, config.statePath, reported.state, alarm),
  });

  return {
    ...result,
    problems: ownChecks.flatMap((check) => (check.fault === null ? [] : [check.fault.line])),
  };
}

interface UsableReported {
  readonly state: Reported;
  readonly ownCheck: OwnCheck;
}

async function readUsableReported(
  watch: WatchOnce,
  statePath: string,
  alarm: Notifier,
): Promise<UsableReported> {
  const read = await toSettledResult(watch.readReported(statePath));

  if (read.status === 'fulfilled') {
    return { state: read.value, ownCheck: { id: 'stu-watch.reported-file', fault: null } };
  }

  // The file may be whole, such as one the watcher has no right to read, so no save may replace it.
  if (!(read.reason instanceof SyntaxError || read.reason instanceof z.ZodError)) {
    await writeAlarm(
      alarm,
      `the watcher cannot read its reported file (${formatErrorCode(read.reason)}), so no check runs until it can`,
      'unread',
    );

    throw read.reason;
  }

  const copy = await toSettledResult(watch.writeDamagedCopy(statePath));

  const kept = copy.status === 'fulfilled' ? `, and kept a copy at ${copy.value}` : '';

  return {
    state: { faults: {}, lastRun: {} },
    ownCheck: {
      id: 'stu-watch.reported-file',
      fault: {
        key: 'damaged',
        line: `the file of what the watcher had told stu was damaged, so the watcher started a new one${kept}. It sends every fault that is still open again, and no recovery for one that ended before this run`,
      },
    },
  };
}

// The text and the basis stay the same while the failure lasts, so stu hears of it once.
async function writeAlarm(alarm: Notifier, problem: string, basis: string): Promise<void> {
  await sendUnsavedMessage(
    alarm,
    `FAULT stu-watch.reported-file: ${problem}. No recovery message follows this one`,
    basis,
  );
}

// A run can save, then fail to save again. The alarm's key comes from the last state saved, which the
// next run reads, so both runs send the alarm under one key.
function makeReportedWriter(
  watch: WatchOnce,
  statePath: string,
  state: Reported,
  alarm: Notifier,
): (next: Reported) => Promise<void> {
  const file = { saved: state };

  return async (next) => {
    const write = await toSettledResult(watch.writeReported(statePath, toReportedFile(next)));

    if (write.status === 'rejected') {
      await writeAlarm(
        alarm,
        `the watcher cannot save its reported file (${formatErrorCode(write.reason)}), so it reports nothing new until it can`,
        JSON.stringify(file.saved),
      );

      throw write.reason;
    }

    file.saved = next;
  };
}
