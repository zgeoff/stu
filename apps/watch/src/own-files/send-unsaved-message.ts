import { createHash } from 'node:crypto';
import type { Notifier, SendOutcome } from '@stu/model';
import { match } from 'ts-pattern';

// Sends a message whose send key the reported file doesn't hold. The key comes from the text and the
// basis, so while both stay the same, atc runs the message once and not on every run.
export async function sendUnsavedMessage(
  notifier: Notifier,
  text: string,
  basis: string,
): Promise<SendOutcome> {
  const hash = createHash('sha256').update(`${text}\n${basis}`).digest('hex');
  const idempotencyKey = `stu-watch:${hash.slice(0, 32)}`;

  const sent = await notifier.send({ text, idempotencyKey });

  // atc never runs the first key now, on this run or a later one, so each run moves on to the second
  return match(sent)
    .returnType<Promise<SendOutcome> | SendOutcome>()
    .with({ kind: 'rekey' }, () => notifier.send({ text, idempotencyKey: `${idempotencyKey}:2` }))
    .with({ kind: 'sent' }, { kind: 'failed' }, (settled) => settled)
    .exhaustive();
}
