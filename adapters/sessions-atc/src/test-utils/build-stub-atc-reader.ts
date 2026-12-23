import { createORPCClient } from '@orpc/client';
import type { AtcProcedures, AtcReader } from '@stu/model';
import { match } from 'ts-pattern';
import { z } from 'zod';

const SESSION_INPUT_SCHEMA = z.object({ session: z.string() });

// An atc reader that answers session.list with the list answer, and session.get and events.read with
// the answers recorded for the session they name, through oRPC's client, as the socket client calls
// atc.
export function buildStubAtcReader(
  listAnswer: unknown,
  getAnswers: Readonly<Record<string, unknown>>,
  eventsAnswers: Readonly<Record<string, unknown>> = {},
): AtcReader {
  const procedures = createORPCClient<AtcProcedures>({
    call: (path, input) => {
      const procedure = path.join('.');

      const answer = match(procedure)
        .with('session.list', () => listAnswer)
        .with('events.read', () => eventsAnswers[SESSION_INPUT_SCHEMA.parse(input).session])
        .otherwise(() => getAnswers[SESSION_INPUT_SCHEMA.parse(input).session]);

      return answer === undefined
        ? Promise.reject(new Error(`no recorded answer for ${procedure}`))
        : Promise.resolve(answer);
    },
  });

  return {
    read: async (call) => ({ kind: 'answered', body: await call(procedures) }),
  };
}
