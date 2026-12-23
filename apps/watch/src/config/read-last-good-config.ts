import { readOptionalText, toSettledResult } from '@zgeoff/std';
import { getLastGoodPath } from './get-last-good-path.ts';
import { LAST_GOOD_CONFIG_SCHEMA } from './last-good-config-schema.ts';
import type { LastGoodConfig } from './last-good-config-schema.ts';

// null: no config has loaded yet, or its copy can't be read. The next config that loads writes the
// copy again.
export async function readLastGoodConfig(configPath: string): Promise<LastGoodConfig | null> {
  const read = await toSettledResult(readLastGoodFile(getLastGoodPath(configPath)));

  return read.status === 'fulfilled' ? read.value : null;
}

async function readLastGoodFile(path: string): Promise<LastGoodConfig | null> {
  const text = await readOptionalText(path);

  if (text === undefined) {
    return null;
  }

  const parsed: unknown = JSON.parse(text);

  return LAST_GOOD_CONFIG_SCHEMA.parse(parsed);
}
