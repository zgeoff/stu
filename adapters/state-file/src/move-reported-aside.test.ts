import { expect, onTestFinished, test } from 'bun:test';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { moveReportedAside } from './move-reported-aside.ts';

test('it keeps the newest damaged file beside the path, in place of the one before', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'stu-test-'));

  onTestFinished(() => rm(folder, { recursive: true, force: true }));

  const path = join(folder, 'reported.json');

  await writeFile(`${path}.damaged`, 'older');
  await writeFile(path, 'newer');

  const kept = await moveReportedAside(path);
  const text = await readFile(kept, 'utf8');
  const names = await readdir(folder);

  expect({ kept, text, names }).toStrictEqual({
    kept: `${path}.damaged`,
    text: 'newer',
    names: ['reported.json.damaged'],
  });
});
