import { expect, onTestFinished, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeDamagedCopy } from './write-damaged-copy.ts';

test('it copies the file over the copy kept before, and leaves the file where it is', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'stu-test-'));

  onTestFinished(() => rm(folder, { recursive: true, force: true }));

  const path = join(folder, 'reported.json');

  await writeFile(`${path}.damaged`, 'older');
  await writeFile(path, 'newer');

  const copyPath = await writeDamagedCopy(path);
  const copied = await readFile(copyPath, 'utf8');
  const left = await readFile(path, 'utf8');

  expect({ copyPath, copied, left }).toStrictEqual({
    copyPath: `${path}.damaged`,
    copied: 'newer',
    left: 'newer',
  });
});
