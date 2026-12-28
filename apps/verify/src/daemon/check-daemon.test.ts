import { expect, onTestFinished, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AtcReader } from '@stu/model';
import { checkDaemon } from './check-daemon.ts';

async function setupTest() {
  const root = await mkdtemp(join(tmpdir(), 'stu-test-'));
  const outside = await mkdtemp(join(tmpdir(), 'stu-test-'));

  onTestFinished(() => rm(root, { recursive: true, force: true }));
  onTestFinished(() => rm(outside, { recursive: true, force: true }));

  const socket = join(root, 'run', 'atc-daemon.sock');
  const outsideSocket = join(outside, 'atc-daemon.sock');

  await mkdir(join(root, 'run'));
  await writeFile(socket, '');
  await writeFile(outsideSocket, '');

  const endpoints = {
    root,
    home: join(root, 'home'),
    runtime: join(root, 'run'),
    socket,
    session: 's1-k9q1r',
    probePort: '4100',
    grafanaPort: '4101',
  };

  return {
    endpoints,
    outsideSocket,
    check: (harness: string, socketPath = socket) => {
      const reader: AtcReader = {
        read: () =>
          Promise.resolve({
            kind: 'answered',
            body: {
              session: {
                lifecycle: { desired: 'run', vm: 'none', harness, attachment: 'local' },
              },
            },
          }),
      };

      return checkDaemon(reader, { ...endpoints, socket: socketPath });
    },
  };
}

test('it returns the socket and session of a run whose session is running', async () => {
  const ctx = await setupTest();
  const checked = await ctx.check('running');

  expect(checked).toStrictEqual({ socket: ctx.endpoints.socket, session: 's1-k9q1r' });
});

test('it fails a run whose session harness is not running', async () => {
  const ctx = await setupTest();

  await expect(ctx.check('exited')).rejects.toThrow('has harness exited, not running');
});

test('it fails a run whose socket is outside its root', async () => {
  const ctx = await setupTest();

  await expect(ctx.check('running', ctx.outsideSocket)).rejects.toThrow('is outside the run');
});
