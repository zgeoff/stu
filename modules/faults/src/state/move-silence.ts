import type { Reported } from '@stu/model';
import { match } from 'ts-pattern';

// The silence after a send. It starts at the first failed one, and a send that atc takes ends it. When
// another message is still owed then, a new silence starts for that one. A silence that owes stu a
// summary lasts until atc takes the summary, which ends it as it settles.
export function moveSilence(reported: Reported, sent: 'taken' | 'failed', at: string): Reported {
  const { silence, ...rest } = reported;
  const isOwing = Object.values(rest.faults).some((fault) => fault.owed !== null);

  return match(sent)
    .with('failed', () => ({ ...rest, silence: silence ?? { since: at, sendKey: null } }))
    .with('taken', () => {
      if (silence?.sendKey !== undefined && silence.sendKey !== null) {
        return reported;
      }

      return silence !== undefined && isOwing
        ? { ...rest, silence: { since: at, sendKey: null } }
        : rest;
    })
    .exhaustive();
}
