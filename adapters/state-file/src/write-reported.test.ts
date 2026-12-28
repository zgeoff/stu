import { expect, onTestFinished, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readReported } from './read-reported.ts';
import { writeReported } from './write-reported.ts';

async function setupTest() {
  const folder = await mkdtemp(join(tmpdir(), 'stu-test-'));

  onTestFinished(() => rm(folder, { recursive: true, force: true }));

  return { folder };
}

test('it writes a file that reads back as the same reported state, an owed notice and lastSeen included', async () => {
  const ctx = await setupTest();

  const path = join(ctx.folder, 'state', 'reported.json');

  const reported = {
    faults: {
      'tunnel:a:22': {
        check: 'tunnel',
        line: 'no answer from a:22',
        since: '2026-11-17T08:00:00.000Z',
        owed: 'open' as const,
        sendKey: 'stu-watch:0f3a',
      },
      'missed:DiskFull/0a1b/2026-11-17T07:00:00Z': {
        check: 'missed',
        line: 'DiskFull fired from 2026-11-17T07:00:00Z to 2026-11-17T07:20:00Z',
        since: '2026-11-17T08:00:00.000Z',
        isNotice: true as const,
        owed: 'open' as const,
        sendKey: 'stu-watch:9c2d',
      },
    },
    lastRun: { tunnel: '2026-11-17T08:00:00.000Z', missed: '2026-11-17T08:00:00.000Z' },
    lastSeen: { missed: '2026-11-17T07:59:00.000Z' },
  };

  await writeReported(path, reported);

  const readBack = await readReported(path);

  expect(readBack).toStrictEqual(reported);
});

test('it leaves no temp file behind when the write fails', async () => {
  const ctx = await setupTest();

  const path = join(ctx.folder, 'reported.json');

  // a folder where the file goes, so the rename fails
  await mkdir(path);

  await expect(writeReported(path, { faults: {}, lastRun: {} })).rejects.toThrow();

  const names = await readdir(ctx.folder);

  expect(names).toStrictEqual(['reported.json']);
});

test('it leaves only the reported file in the folder after a write', async () => {
  const ctx = await setupTest();

  await writeReported(join(ctx.folder, 'reported.json'), { faults: {}, lastRun: {} });

  const names = await readdir(ctx.folder);

  expect(names).toStrictEqual(['reported.json']);
});
