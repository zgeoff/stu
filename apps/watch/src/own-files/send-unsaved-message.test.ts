import { expect, test } from 'bun:test';
import type { Notifier, SendOutcome } from '@stu/model';
import { sendUnsavedMessage } from './send-unsaved-message.ts';

test('it sends again under a second key when atc never runs the first one again', async () => {
  const outcomes: SendOutcome[] = [{ kind: 'rekey', reason: 'outcome_unknown' }, { kind: 'sent' }];
  const keys: string[] = [];

  const notifier: Notifier = {
    send: (message) => {
      keys.push(message.idempotencyKey);

      return Promise.resolve(outcomes.shift() ?? { kind: 'failed', reason: 'a third send' });
    },
  };

  const sent = await sendUnsavedMessage(notifier, 'the disk is full', 'basis-a');

  expect({ sent, keys }).toStrictEqual({
    sent: { kind: 'sent' },
    keys: [
      expect.stringMatching(/^stu-watch:[0-9a-f]{32}$/u),
      expect.stringMatching(/^stu-watch:[0-9a-f]{32}:2$/u),
    ],
  });
});
