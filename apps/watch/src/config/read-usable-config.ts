import type { Notifier, NotifierTable, WatchConfig } from '@stu/model';
import { toSettledResult } from '@zgeoff/std';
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
