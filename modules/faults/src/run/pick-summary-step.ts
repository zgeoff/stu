import type { Reported, SendOutcome } from '@stu/model';
import { match } from 'ts-pattern';
import { buildNextSendKey } from '../state/build-next-send-key.ts';
import { requireSummaryKey } from '../state/require-summary-key.ts';
import type { SendStep } from './pick-send-step.ts';

// What the owed summary's send came to, and the file that follows. The tries left count this send
// among them.
export function pickSummaryStep(
  reported: Reported,
  outcome: SendOutcome,
  triesLeft: number,
): SendStep {
  const { silence, ...settled } = reported;

  return match(outcome)
    .returnType<SendStep>()
    .with({ kind: 'sent' }, () => ({ kind: 'sent', state: settled }))
    .with({ kind: 'failed' }, (failed) => ({ kind: 'failed', reason: failed.reason }))
    .with({ kind: 'rekey' }, (rekey) => {
      const owed = requireSummaryKey(silence);
      const sendKey = buildNextSendKey(owed.sendKey);

      // the parts atc took were under the old key, so the new key sends every part again
      const state = { ...settled, silence: { since: owed.since, sendKey } };

      return triesLeft > 1
        ? { kind: 'resend', state }
        : { kind: 'gave-up', state, reason: rekey.reason };
    })
    .exhaustive();
}
