import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';

async function setupTest() {
  const settingsText = await Bun.file(join(import.meta.dir, '.github/ci.yml')).text();
  const manifest: unknown = await Bun.file(join(import.meta.dir, 'package.json')).json();

  const settings = z.object({ scripts: z.array(z.string()).min(1) }).parse(parse(settingsText));
  const packageScripts = z.object({ scripts: z.record(z.string(), z.string()) }).parse(manifest);

  return { listed: settings.scripts, scriptNames: Object.keys(packageScripts.scripts) };
}

test('it lists in .github/ci.yml only scripts that package.json holds', async () => {
  const ctx = await setupTest();

  expect(ctx.listed.filter((name) => !ctx.scriptNames.includes(name))).toStrictEqual([]);
});
