import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Notifier, NotifierTable, SendOutcome, WatchConfig } from '@stu/model';
import { toSettledResult } from '@zgeoff/std';
import type { Clock } from '@zgeoff/std';
import { createTimedNotifier } from '../create-timed-notifier.ts';
import { formatErrorCode } from '../own-files/format-error-code.ts';
import type { OwnCheck } from '../own-files/types.ts';
import { formatConfigReason } from './format-config-reason.ts';
import { readLastGoodConfig } from './read-last-good-config.ts';
import { UnknownNotifierError } from './unknown-notifier-error.ts';
import { writeLastGoodConfig } from './write-last-good-config.ts';

export interface ConfigSource {
  readonly configPath: string;
  readonly readConfig: (configPath: string) => Promise<WatchConfig>;
  readonly notifiers: NotifierTable;
  readonly clock: Pick<Clock, 'now' | 'sleep'>;
}

export interface UsableConfig {
  // null: the config doesn't load, so nobody knows its checks
  readonly checks: WatchConfig['checks'] | null;
  readonly statePath: string;
  readonly notifier: Notifier;
  readonly ownChecks: readonly OwnCheck[];
}

// A config that doesn't load names nobody to tell, so the run falls back on where the last good one
// reached stu. Without one, it rejects with the config's own error.
export async function readUsableConfig(source: ConfigSource): Promise<UsableConfig> {
  const read = await toSettledResult(readConfigWithNotifier(source));

  if (read.status === 'fulfilled') {
    return read.value;
  }

  const lastGood = await readLastGoodConfig(source.configPath);

  if (lastGood === null) {
    throw read.reason;
  }

  return {
    checks: null,
    statePath: lastGood.statePath,
    notifier: createNotifier(source.notifiers, lastGood.notify),
    ownChecks: [
      {
        id: 'stu-watch.config',
        fault: {
          key: 'unreadable',
          line: `the watcher cannot load its config, so no check runs until it is fixed: ${formatConfigReason(read.reason)}`,
        },
      },
    ],
  };
}

async function readConfigWithNotifier(source: ConfigSource): Promise<UsableConfig> {
  const config = await source.readConfig(source.configPath);

  const notifier = createNotifier(source.notifiers, config.notify);

  const lastGood = await readLastGoodConfig(source.configPath);

  // The copy holds the only address known to work, so a new one replaces it once a message gets there.
  if (lastGood !== null && !isDeepStrictEqual(lastGood.notify, config.notify)) {
    const sent = await sendNotifyChange(source, notifier, config.notify);

    if (sent.kind !== 'sent') {
      return {
        checks: config.checks,
        statePath: config.statePath,
        notifier: createNotifier(source.notifiers, lastGood.notify),
        ownChecks: [
          {
            id: 'stu-watch.config',
            fault: {
              key: 'notify',
              line: `the watcher cannot send through the changed notify block of its config (${sent.reason}), so it still sends here`,
            },
          },
        ],
      };
    }
  }

  const copy = await toSettledResult(
    writeLastGoodConfig(source.configPath, { notify: config.notify, statePath: config.statePath }),
  );

  return {
    checks: config.checks,
    statePath: config.statePath,
    notifier,
    ownChecks: [
      { id: 'stu-watch.config', fault: null },
      {
        id: 'stu-watch.config-copy',
        fault:
          copy.status === 'fulfilled'
            ? null
            : {
                key: 'unsaved',
                line: `the watcher cannot save where to reach stu beside its config (${formatErrorCode(copy.reason)}), so a later mistake in the config may go unreported`,
              },
      },
    ],
  };
}

// No check runs without a notifier to tell stu what it found, so an unknown kind fails the config.
function createNotifier(notifiers: NotifierTable, notify: WatchConfig['notify']): Notifier {
  const { kind, ...params } = notify;
  const makeNotifier = Object.hasOwn(notifiers, kind) ? notifiers[kind] : undefined;

  if (makeNotifier === undefined) {
    throw new UnknownNotifierError(kind);
  }

  return makeNotifier(params);
}

// A hung atc may not take the time that the checks need.
const NOTIFY_CHANGE_MS = 5000;

function sendNotifyChange(
  source: ConfigSource,
  notifier: Notifier,
  notify: WatchConfig['notify'],
): Promise<SendOutcome> {
  const endMs = source.clock.now() + NOTIFY_CHANGE_MS;

  const timed = createTimedNotifier(notifier, {
    sendUntilMs: endMs,
    sendsEndMs: endMs,
    clock: source.clock,
  });

  const hash = createHash('sha256').update(JSON.stringify(notify)).digest('hex');

  // The key stays the same for one block, so while the copy can't be saved, atc runs this once and
  // not every minute.
  return timed.send({
    text: 'stu-watch sends its messages here from now on, because the notify block of its config changed',
    idempotencyKey: `stu-watch:notify:${hash.slice(0, 32)}`,
  });
}
