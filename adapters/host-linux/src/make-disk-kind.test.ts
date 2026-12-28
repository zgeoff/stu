import { expect, onTestFinished, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildMockKindContext } from '@stu/model/test-utils/build-mock-kind-context';
import { createHostLinux } from './create-host-linux.ts';
import { makeDiskKind } from './make-disk-kind.ts';

async function setupTest() {
  const folder = await mkdtemp(join(tmpdir(), 'stu-test-'));

  onTestFinished(() => rm(folder, { recursive: true, force: true }));

  return { folder, kind: makeDiskKind(createHostLinux({ procRoot: join(folder, 'proc') })) };
}

// df rounds a filesystem's share in use up to a whole percent, so one that holds the test's folder
// is at least 1% full.
test('it sees one fault keyed by the path for a filesystem over the limit', async () => {
  const ctx = await setupTest();
  const faults = await ctx.kind({ paths: [ctx.folder], maxUsedPct: 0 }, buildMockKindContext());

  expect(faults).toStrictEqual([
    {
      key: ctx.folder,
      line: expect.stringMatching(/ is \d+% full \(\d+\.\d GiB free\), over 0%$/u),
    },
  ]);
});

test('it sees no fault for a filesystem within the limit', async () => {
  const ctx = await setupTest();

  const faults = await ctx.kind(
    { paths: [ctx.folder, ctx.folder], maxUsedPct: 100 },
    buildMockKindContext(),
  );

  expect(faults).toStrictEqual([]);
});

test('it throws for a path that does not exist', async () => {
  const ctx = await setupTest();

  await expect(
    ctx.kind({ paths: [join(ctx.folder, 'missing')], maxUsedPct: 90 }, buildMockKindContext()),
  ).rejects.toThrow();
});

test('it throws for a folder with nothing mounted on it when its path must be mounted', async () => {
  const ctx = await setupTest();

  const faults = ctx.kind(
    { paths: [ctx.folder], maxUsedPct: 90, mustBeMounted: true },
    buildMockKindContext(),
  );

  await expect(faults).rejects.toThrow(`${ctx.folder} is not a mount point`);
});

test('it reads a path that must be mounted and is', async () => {
  const ctx = await setupTest();

  const faults = await ctx.kind(
    { paths: ['/'], maxUsedPct: 100, mustBeMounted: true },
    buildMockKindContext(),
  );

  expect(faults).toStrictEqual([]);
});

test('it throws an unrecognized_keys issue that names an unknown param', async () => {
  const ctx = await setupTest();

  await expect(
    ctx.kind({ paths: [ctx.folder], maxUsedPct: 90, maxUsedPercent: 80 }, buildMockKindContext()),
  ).rejects.toMatchObject({
    issues: [
      {
        code: 'unrecognized_keys',
        keys: ['maxUsedPercent'],
        message: 'Unrecognized key: "maxUsedPercent"',
      },
    ],
  });
});
