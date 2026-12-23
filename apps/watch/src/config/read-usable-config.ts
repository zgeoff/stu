import { formatReason } from '@stu/faults';
import type { Fault, Notifier, NotifierTable, WatchConfig } from '@stu/model';
import { toSettledResult } from '@zgeoff/std';
import { readLastGoodConfig } from './read-last-good-config.ts';
import { writeLastGoodConfig } from './write-last-good-config.ts';

export interface ConfigSource {
  readonly configPath: string;
  readonly readConfig: (configPath: string) => Promise<WatchConfig>;
  readonly notifiers: NotifierTable;
}

export interface UsableConfig {
  // null: the config can't be read, so nobody knows its checks
  readonly checks: WatchConfig['checks'] | null;
  readonly statePath: string;
  readonly notifier: Notifier;

  // what is wrong with the config itself
  readonly faults: readonly Fault[];
}

// A config that doesn't load still names nobody to tell, so the run falls back on where the last
// good one reached stu. Without one, it rejects with the config's own error.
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
    faults: [
      {
        key: 'config',
        line: `the watcher cannot read its config, so no check runs until it is fixed: ${formatConfigReason(read.reason)}`,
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
    faults:
      copy.status === 'fulfilled'
        ? []
        : [
            {
              key: 'config-copy',
              line: `the watcher cannot save where to reach stu, so a later mistake in its config may go unreported: ${formatReason(copy.reason)}`,
            },
          ],
  };
}

// No check runs without a notifier to tell stu what it found, so an unknown kind fails the config.
function createNotifier(notifiers: NotifierTable, notify: WatchConfig['notify']): Notifier {
  const { kind, ...params } = notify;
  const makeNotifier = Object.hasOwn(notifiers, kind) ? notifiers[kind] : undefined;

  if (makeNotifier === undefined) {
    throw new Error(`no notifier kind named ${kind}`);
  }

  return makeNotifier(params);
}

// A JSON parser's message can quote the text around the mistake, which may be a token.
function formatConfigReason(error: unknown): string {
  return error instanceof SyntaxError ? 'it is not valid JSON' : formatReason(error);
}
