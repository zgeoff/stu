import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Reported } from '@stu/model';
import { toSettledResult } from '@zgeoff/std';

// The rename replaces the file whole, so a run killed mid-write leaves the last good file.
export async function writeReported(path: string, reported: Reported): Promise<void> {
  const temp = `${path}.${process.pid}.tmp`;

  await mkdir(dirname(path), { recursive: true });

  try {
    await writeFile(temp, `${JSON.stringify(reported, null, 2)}\n`);
    await rename(temp, path);
  } catch (error) {
    // each run has its own temp name, so a full disk would gather one more file a minute
    await toSettledResult(rm(temp, { force: true }));

    throw error;
  }
}
