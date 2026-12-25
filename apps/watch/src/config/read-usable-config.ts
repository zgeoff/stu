import { isDeepStrictEqual } from 'node:util';
import type { Notifier, NotifierTable, SendOutcome, WatchConfig } from '@stu/model';
import { toSettledResult } from '@zgeoff/std';
import type { Clock } from '@zgeoff/std';
import { match } from 'ts-pattern';
import { createTimedNotifier } from '../create-timed-notifier.ts';
import { formatErrorCode } from '../own-files/format-error-code.ts';
import { sendUnsavedMessage } from '../own-files/send-unsaved-message.ts';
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

// Where the run keeps its reported file, read before the run takes the file's lock, and the rest of
// the config, resolved under the lock. Resolving it can send stu a message, such as the news of a
// changed notify block, and a run that finds the lock held sends nothing.
export interface ConfigRead {
  readonly statePath: string;
  readonly resolve: () => Promise<UsableConfig>;
}

// A config that doesn't load names nobody to tell, so the run falls back on where the last good one
// reached stu. Without one, it rejects with the config's own error.
export async function readUsableConfig(source: ConfigSource): Promise<ConfigRead> {
  const read = await toSettledResult(readConfigNotify(source));

  if (read.status === 'fulfilled') {
    const config = read.value;

    return {
      statePath: config.statePath,
      resolve: async () => {
        const resolved = await toSettledResult(resolveConfigRoute(source, config));

        if (resolved.status === 'fulfilled') {
          return resolved.value;
        }

        // the run holds the lock of this path, so the fallback keeps it
        const fallback = await readFallbackConfig(source, resolved.reason);

        return { ...fallback, statePath: config.statePath };
      },
    };
  }

  const fallback = await readFallbackConfig(source, read.reason);

  return { statePath: fallback.statePath, resolve: () => Promise.resolve(fallback) };
}

// The config, with its notifier known to the watcher, which sends nothing yet.
async function readConfigNotify(source: ConfigSource): Promise<WatchConfig> {
  const config = await source.readConfig(source.configPath);

  createNotifier(source.notifiers, config.notify);

  return config;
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

async function resolveConfigRoute(
  source: ConfigSource,
  config: WatchConfig,
): Promise<UsableConfig> {
  const route = await readRoute(source, config.notify);

  const copy = await toSettledResult(
    writeLastGoodConfig(source.configPath, { notify: route.notify, statePath: config.statePath }),
  );

  return {
    checks: config.checks,
    statePath: config.statePath,
    notifier: createNotifier(source.notifiers, route.notify),
    ownChecks: [
      { id: 'stu-watch.config', fault: route.fault },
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

interface Route {
  readonly notify: WatchConfig['notify'];
  readonly fault: OwnCheck['fault'];
}

// A changed notify block may name a session that atc refuses. The copy holds the last address that
// worked, so the run keeps that one until a message gets through to the new one.
async function readRoute(source: ConfigSource, notify: WatchConfig['notify']): Promise<Route> {
  const notifier = createNotifier(source.notifiers, notify);

  const lastGood = await readLastGoodConfig(source.configPath);

  if (lastGood === null || isDeepStrictEqual(lastGood.notify, notify)) {
    return { notify, fault: null };
  }

  const sent = await sendNotifyChange(source, notifier, notify);

  return match(sent)
    .returnType<Route>()
    .with({ kind: 'sent' }, () => ({ notify, fault: null }))
    .with({ kind: 'failed' }, { kind: 'rekey' }, (unsent) => ({
      notify: lastGood.notify,
      fault: {
        key: 'notify',
        line: `the watcher cannot send through the changed notify block of its config (${unsent.reason}), so it still sends here`,
      },
    }))
    .exhaustive();
}

// With a check that runs to its own timeout, this still leaves the run time to send.
const NOTIFY_CHANGE_MS = 3000;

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

  return sendUnsavedMessage(
    timed,
    'the config of stu-watch now names this session for its messages',
    JSON.stringify(notify),
  );
}

async function readFallbackConfig(source: ConfigSource, reason: unknown): Promise<UsableConfig> {
  const lastGood = await readLastGoodConfig(source.configPath);

  if (lastGood === null) {
    throw reason;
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
          line: `the watcher cannot load its config, so no check runs until it is fixed: ${formatConfigReason(reason)}`,
        },
      },
    ],
  };
}
