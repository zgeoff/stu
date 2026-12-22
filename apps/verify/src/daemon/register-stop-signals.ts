import { createBackgroundWork } from '@zgeoff/std';

export interface SignalTarget {
  readonly once: (signal: 'SIGTERM' | 'SIGINT', listener: () => void) => unknown;
  readonly exit: (code: number) => unknown;
}

// Stops the run on the first SIGTERM or SIGINT, then ends the process. A stop that fails ends it
// with exit code 1, so the caller learns that the run was left behind.
export function registerStopSignals(target: SignalTarget, stop: () => Promise<void>) {
  const stopping = createBackgroundWork({
    onError: (error, label) => {
      console.error(`${label} failed:`, error);
      target.exit(1);
    },
  });

  const stopAndExit = async () => {
    await stop();

    target.exit(0);
  };

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    target.once(signal, () => {
      stopping.run('stop the verify run', stopAndExit);
    });
  }
}
