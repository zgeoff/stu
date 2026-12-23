import { rename, writeFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { getLastGoodPath } from './get-last-good-path.ts';
import type { LastGoodConfig } from './last-good-config-schema.ts';
import { readLastGoodConfig } from './read-last-good-config.ts';

// The rename replaces the copy whole, so a write cut short leaves the copy that still reaches stu.
export async function writeLastGoodConfig(
  configPath: string,
  config: LastGoodConfig,
): Promise<void> {
  const held = await readLastGoodConfig(configPath);

  if (isDeepStrictEqual(held, config)) {
    return;
  }

  const path = getLastGoodPath(configPath);

  await writeFile(`${path}.tmp`, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await rename(`${path}.tmp`, path);
}
