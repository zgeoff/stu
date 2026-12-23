import { writeFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { getLastGoodPath } from './get-last-good-path.ts';
import type { LastGoodConfig } from './last-good-config-schema.ts';
import { readLastGoodConfig } from './read-last-good-config.ts';

export async function writeLastGoodConfig(
  configPath: string,
  config: LastGoodConfig,
): Promise<void> {
  const held = await readLastGoodConfig(configPath);

  if (!isDeepStrictEqual(held, config)) {
    await writeFile(getLastGoodPath(configPath), `${JSON.stringify(config, null, 2)}\n`, {
      mode: 0o600,
    });
  }
}
