import type { Fault, Kind, SessionSnapshot, SessionsPort, UnseenFault } from '@stu/model';
import type { Clock } from '@zgeoff/std';
import { z } from 'zod';

const STUCK_PARAMS = z.strictObject({
  stuckMin: z.number().positive(),
});

export function makeStuckSessionKind(sessions: SessionsPort, clock: Pick<Clock, 'now'>): Kind {
  return async (params) => {
    const limits = STUCK_PARAMS.parse(params);

    const listed = await sessions.listSessions();

    const nowMs = clock.now();

    const found = await Promise.all(
      listed
        .filter((session) => session.state === 'working')
        .map((session) =>
          nowMs - session.lastActivityAt > limits.stuckMin * 60_000
            ? Promise.resolve([buildStuckFault(session, nowMs)])
            : readUnseenFaults(sessions, session),
        ),
    );

    return found.flat();
  };
}

function buildStuckFault(session: SessionSnapshot, nowMs: number): Fault {
  const quietMin = Math.floor((nowMs - session.lastActivityAt) / 60_000);

  return {
    key: session.id,
    line: `session ${session.name} is working with no activity for ${quietMin} min. A message to it doesn't clear this, only its own work does`,
  };
}

// atc counts a message that reaches a session as activity. When that is the newest activity, a hung
// session looks the same as a busy one.
async function readUnseenFaults(
  sessions: SessionsPort,
  session: SessionSnapshot,
): Promise<UnseenFault[]> {
  const arrivals = await sessions.readArrivalTimes(session.id);

  return arrivals.some((atMs) => atMs >= session.lastActivityAt)
    ? [{ key: session.id, isUnseen: true }]
    : [];
}
