import { SESSION_LIFECYCLE_SCHEMA } from '@atcx/contract';
import type { AtcAnswer, AtcReader, SessionSnapshot, SessionsPort } from '@stu/model';
import { match } from 'ts-pattern';
import { z } from 'zod';

// Only the fields the session kinds read, so a change to any other field leaves them working. The
// contract's descriptor schema is refined, so it cannot be narrowed with pick().
const LISTED_SESSION_SCHEMA = z.object({
  id: z.string(),
  name: z.string(),
  state: z.enum(['idle', 'working', 'blocked', 'done', 'error', 'exited']),
  lifecycle: SESSION_LIFECYCLE_SCHEMA,
});

const SESSION_LIST_SCHEMA = z.object({ sessions: z.array(LISTED_SESSION_SCHEMA) });
const SESSION_GET_SCHEMA = z.object({ lastActivityAt: z.number() });

// The events that record what came to the session from outside. Every other event is its own work.
const ARRIVAL_KINDS = new Set([
  'message-queued',
  'message-delivered',
  'notice-queued',
  'notice-delivered',
]);

const EVENT_SCHEMA = z.object({ at: z.number(), kind: z.string() });
const EVENTS_PAGE_SCHEMA = z.object({ events: z.array(EVENT_SCHEMA) });

export function createSessionsAtc(atc: AtcReader): SessionsPort {
  return {
    listSessions: async () => {
      const listAnswer = await atc.read((procedures) => procedures.session.list({}));

      const listed = SESSION_LIST_SCHEMA.parse(
        parseAnswerBody('/session/list', listAnswer),
      ).sessions;

      return Promise.all(
        listed.map(async (session): Promise<SessionSnapshot> => {
          const getAnswer = await atc.read((procedures) =>
            procedures.session.get({ session: session.id }),
          );

          return {
            id: session.id,
            name: session.name,
            state: session.state,
            desired: session.lifecycle.desired,
            harness: session.lifecycle.harness,
            lastActivityAt: SESSION_GET_SCHEMA.parse(parseAnswerBody('/session/get', getAnswer))
              .lastActivityAt,
          };
        }),
      );
    },
    readArrivalTimes: async (sessionID) => {
      // with no cursor, atc answers with the session's newest events
      const answer = await atc.read((procedures) =>
        procedures.events.read({ session: sessionID, waitMs: 0 }),
      );

      return EVENTS_PAGE_SCHEMA.parse(parseAnswerBody('/events/read', answer))
        .events.filter((event) => ARRIVAL_KINDS.has(event.kind))
        .map((event) => event.at);
    },
  };
}

// A kind that cannot read atc cannot look, so it throws, and the run opens its cannot-run fault.
function parseAnswerBody(path: string, answer: AtcAnswer): unknown {
  return match(answer)
    .with({ kind: 'answered' }, (answered) => answered.body)
    .with({ kind: 'refused' }, (refused) => {
      throw new Error(`atc refused ${path}: ${refused.code}`);
    })
    .with({ kind: 'unreached' }, (unreached) => {
      throw new Error(`atc read ${path} failed: ${unreached.reason}`);
    })
    .exhaustive();
}
