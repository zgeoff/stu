import { expect, onTestFinished, spyOn, test } from 'bun:test';
import { registerStopSignals } from './register-stop-signals.ts';

function setupTest() {
  const listeners = new Map<string, () => void>();

  const exited = Promise.withResolvers<number>();

  return {
    listeners,
    exited: exited.promise,
    target: {
      once: (signal: string, listener: () => void) => listeners.set(signal, listener),
      exit: exited.resolve,
    },
  };
}

test.each(['SIGTERM', 'SIGINT'])('it stops the run and exits 0 on %s', async (signal) => {
  const ctx = setupTest();
  const run = { isStopped: false };

  registerStopSignals(ctx.target, () => {
    run.isStopped = true;

    return Promise.resolve();
  });

  ctx.listeners.get(signal)?.();

  const code = await ctx.exited;

  expect({ code, isStopped: run.isStopped }).toStrictEqual({ code: 0, isStopped: true });
});

test('it exits 1 and logs the error when the run cannot be stopped', async () => {
  const ctx = setupTest();
  const log = spyOn(console, 'error').mockImplementation(() => {});

  onTestFinished(() => {
    log.mockRestore();
  });

  const failure = new Error('the run folder is busy');

  registerStopSignals(ctx.target, () => Promise.reject(failure));
  ctx.listeners.get('SIGTERM')?.();

  const code = await ctx.exited;

  expect(code).toBe(1);
  expect(log).toHaveBeenCalledWith('stop the verify run failed:', failure);
});
