import { expect, onTestFinished, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProgramRunner } from './create-program-runner.ts';

function setupTest() {
  return { runProgram: createProgramRunner(Bun.spawn) };
}

test('it gives the exit code and stdout, and passes only the env it is given', async () => {
  const ctx = setupTest();

  const result = await ctx.runProgram(['/bin/sh', '-c', 'echo "$STU_TEST_VALUE:$HOME"; exit 3'], {
    env: { STU_TEST_VALUE: 'given' },
    timeoutMs: 5000,
  });

  expect(result).toStrictEqual({ code: 3, stdout: 'given:\n' });
});

test('it leaves stderr out of the result', async () => {
  const ctx = setupTest();

  const result = await ctx.runProgram(['/bin/sh', '-c', 'echo secret-on-stderr >&2'], {
    env: {},
    timeoutMs: 5000,
  });

  expect(result).toStrictEqual({ code: 0, stdout: '' });
});

test('it kills a program that runs past the timeout and gives exit 137 and an empty stdout', async () => {
  const ctx = setupTest();

  const result = await ctx.runProgram(['/bin/sh', '-c', 'exec sleep 5'], {
    env: {},
    timeoutMs: 50,
  });

  expect(result).toStrictEqual({ code: 137, stdout: '' });
});

test('it gives a killed program exit 137 and an empty stdout while a child it started still holds stdout open', async () => {
  const ctx = setupTest();

  const folder = await mkdtemp(join(tmpdir(), 'stu-test-'));

  const pidPath = join(folder, 'child.pid');

  onTestFinished(async () => {
    const childPID = await readFile(pidPath, 'utf8');

    process.kill(Number(childPID), 'SIGKILL');

    await rm(folder, { recursive: true, force: true });
  });

  const result = await ctx.runProgram(['/bin/sh', '-c', `sleep 30 & echo $! > ${pidPath}; wait`], {
    env: {},
    timeoutMs: 500,
  });

  expect(result).toStrictEqual({ code: 137, stdout: '' });
});
