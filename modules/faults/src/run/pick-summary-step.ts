import type { Reported, SendOutcome } from '@stu/model';
import invariant from 'tiny-invariant';
import { match } from 'ts-pattern';
import { buildNextSendKey } from '../state/build-next-send-key.ts';
import { collectUntoldFaults } from '../state/collect-untold-faults.ts';
import type { SendStep } from './pick-send-step.ts';

// What the send of the summary's pending part came to, and the file that follows. The tries left count
// this send among them. The silence owes no summary once atc took a last part and no other fault opened
// since.
export function pickSummaryStep(
  reported: Reported,
  outcome: SendOutcome,
  triesLeft: number,
): SendStep {
  const { silence, ...settled } = reported;

  invariant(silence?.pending !== undefined, 'the summary has no part to send');

  const { pending, ...summary } = silence;

  return match(outcome)
    .returnType<SendStep>()
    .with({ kind: 'sent' }, () => {
      const faultsTold = [...(summary.faultsTold ?? []), ...pending.faults];
      const state = { ...settled, silence: { ...summary, faultsTold } };
      const isDone = pending.isLast && collectUntoldFaults(state).length === 0;

      return {
        kind: 'sent',
        state: isDone ? { ...settled, silence: { since: summary.since, sendKey: null } } : state,
      };
    })
    .with({ kind: 'failed' }, (failed) => ({ kind: 'failed', reason: failed.reason }))
    .with({ kind: 'rekey' }, (rekey) => {
      const sendKey = buildNextSendKey(pending.sendKey);
      const state = { ...settled, silence: { ...summary, pending: { ...pending, sendKey } } };

      return triesLeft > 1
        ? { kind: 'resend', state }
        : { kind: 'gave-up', state, reason: rekey.reason };
    })
    .exhaustive();
}
