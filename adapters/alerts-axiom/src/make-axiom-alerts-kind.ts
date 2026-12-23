import type { Fault, FetchHTTP, Kind, UnseenFault } from '@stu/model';
import { ignoreRejection, toSettledResult } from '@zgeoff/std';
import type { Clock } from '@zgeoff/std';
import { z } from 'zod';
import { canMonitorResolve } from './can-monitor-resolve.ts';
import { findFiringSince } from './find-firing-since.ts';
import { pickRunFaults } from './pick-run-faults.ts';

export interface AxiomAlertsPorts {
  readonly fetch: FetchHTTP;
  readonly clock: Pick<Clock, 'now' | 'sleep'>;
}

const AXIOM_PARAMS = z.strictObject({
  // Axiom's API, such as https://api.axiom.co
  apiURL: z.url(),

  // an Axiom token that can read the monitors and their datasets
  token: z.string().min(1),
});

// A type outside this list fails the parse, so the check throws and never drops a monitor unread.
const MONITOR = z.looseObject({
  id: z.string().min(1),
  name: z.string(),
  type: z.enum(['Threshold', 'MatchEvent', 'AnomalyDetection', 'NewValues']),
  disabled: z.boolean().optional(),
  skipResolved: z.boolean().optional(),
  notifierIds: z.array(z.string()).nullish(),
});

const MONITORS_ANSWER = z.array(MONITOR);

interface AxiomSource {
  readonly fetch: FetchHTTP;

  // the API's URL without a trailing slash
  readonly base: string;
  readonly token: string;
  readonly clock: Pick<Clock, 'sleep'>;

  // aborts at the kind's deadline
  readonly deadline: AbortSignal;
}

// The watcher fails a check at 30 s with a message that names nothing it read. The kind and each
// request give up first, so a hung request fails with a message that names it.
const KIND_DEADLINE_MS = 25_000;

export function makeAxiomAlertsKind(ports: AxiomAlertsPorts): Kind {
  return async (params) => {
    const axiom = AXIOM_PARAMS.parse(params);
    const now = Temporal.Instant.fromEpochMilliseconds(ports.clock.now());

    const run = new AbortController();

    const source: AxiomSource = {
      fetch: ports.fetch,
      base: axiom.apiURL.replace(/\/$/u, ''),
      token: axiom.token,
      clock: ports.clock,
      deadline: createTimeoutSignal(ports.clock, KIND_DEADLINE_MS, run.signal),
    };

    try {
      const monitors = await readAxiomAnswer(source, {
        url: new URL(`${source.base}/v2/monitors`),
        what: 'monitors',
        schema: MONITORS_ANSWER,
      });

      return await readMonitorFaults(
        source,
        monitors.filter((candidate) => canMonitorResolve(candidate)),
        now,
      );
    } finally {
      run.abort();
    }
  };
}

function createTimeoutSignal(
  clock: Pick<Clock, 'sleep'>,
  timeoutMs: number,
  stop: AbortSignal,
): AbortSignal {
  const timeout = new AbortController();

  ignoreRejection(
    abortAfterSleep(timeout, clock, timeoutMs, stop),
    'a failed sleep aborts the signal with its error, so the request that waits on it fails',
  );

  return timeout.signal;
}

async function abortAfterSleep(
  timeout: AbortController,
  clock: Pick<Clock, 'sleep'>,
  timeoutMs: number,
  stop: AbortSignal,
): Promise<void> {
  const slept = await toSettledResult(clock.sleep(timeoutMs, stop));

  if (stop.aborted) {
    return;
  }

  // a clock that fails leaves no time limit, so the request ends now with the clock's error
  const reason =
    slept.status === 'rejected'
      ? slept.reason
      : new DOMException(`no answer in ${timeoutMs} ms`, 'TimeoutError');

  timeout.abort(reason);
}

interface AxiomRequest<Answer> {
  readonly url: URL;

  // what the request reads, for a thrown message, such as "monitors"
  readonly what: string;
  readonly schema: z.ZodType<Answer>;
}

const REQUEST_LIMIT_MS = 10_000;

// No thrown message quotes the URL, the token or the body: the engine sends it to stu.
async function readAxiomAnswer<Answer>(
  source: AxiomSource,
  request: AxiomRequest<Answer>,
): Promise<Answer> {
  const requestEnd = new AbortController();

  const signal = AbortSignal.any([
    source.deadline,
    createTimeoutSignal(source.clock, REQUEST_LIMIT_MS, requestEnd.signal),
  ]);

  try {
    const response = await source
      .fetch(request.url, {
        headers: { authorization: `Bearer ${source.token}`, accept: 'application/json' },
        signal,
      })
      .catch((error: unknown) => {
        throw buildNoAnswerError(request.what, error);
      });

    if (!response.ok) {
      await response.body?.cancel();

      throw new Error(`axiom answered ${response.status} for ${request.what}`);
    }

    const body: unknown = await response.json().catch((error: unknown) => {
      if (signal.aborted) {
        throw buildNoAnswerError(request.what, error);
      }

      return null;
    });

    const answer = request.schema.safeParse(body);

    if (!answer.success) {
      throw new Error(`axiom gave an answer the kind cannot read for ${request.what}`);
    }

    return answer.data;
  } finally {
    requestEnd.abort();
  }
}

function buildNoAnswerError(what: string, error: unknown): Error {
  return new Error(`axiom gave no answer for ${what} (${toErrorName(error)})`);
}

function toErrorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown error';
}

// Axiom's API limits requests per minute, so the kind sends a small burst, not one request per
// monitor at once.
const HISTORY_READS_AT_ONCE = 4;

async function readMonitorFaults(
  source: AxiomSource,
  monitors: readonly z.output<typeof MONITOR>[],
  now: Temporal.Instant,
): Promise<(Fault | UnseenFault)[]> {
  const found: (readonly (Fault | UnseenFault)[])[] = [];
  const queue = monitors.entries();
  let hasFailed = false;

  const readQueue = async () => {
    for (const [index, monitor] of queue) {
      if (hasFailed) {
        return;
      }

      try {
        found[index] = await readFaultsOfMonitor(source, monitor, now);
      } catch (error) {
        hasFailed = true;
        throw error;
      }
    }
  };

  await Promise.all(Array.from({ length: HISTORY_READS_AT_ONCE }, readQueue));

  return found.flat();
}

const NOTIFICATION = z.looseObject({
  timestamp: z.iso.datetime({ offset: true }),
  state: z.enum(['open', 'closed']),
});

const NOTIFICATIONS_ANSWER = z.array(NOTIFICATION);

const RUNS_ANSWER = z.array(
  z.looseObject({
    timestamp: z.iso.datetime({ offset: true }),
    state: z.enum(['open', 'closed', 'error']),
  }),
);

// A monitor still open from before the window would read as resolved, so the window is long.
const HISTORY_WINDOW = Temporal.Duration.from({ hours: 30 * 24 });

async function readFaultsOfMonitor(
  source: AxiomSource,
  monitor: z.output<typeof MONITOR>,
  now: Temporal.Instant,
): Promise<readonly (Fault | UnseenFault)[]> {
  const url = new URL(`${source.base}/v2/monitors/${encodeURIComponent(monitor.id)}/history`);

  url.searchParams.set('startTime', now.subtract(HISTORY_WINDOW).toString());
  url.searchParams.set('endTime', now.toString());

  const what = `history of ${monitor.id}`;

  // Without a notifier Axiom sends no notification to list, so the kind reads the monitor's runs.
  if ((monitor.notifierIds ?? []).length === 0) {
    url.searchParams.set('kind', 'run');

    const runs = await readAxiomAnswer(source, { url, what, schema: RUNS_ANSWER });

    return pickRunFaults(monitor, runs);
  }

  const notifications = await readAxiomAnswer(source, { url, what, schema: NOTIFICATIONS_ANSWER });

  const firingSince = findFiringSince(notifications);

  return firingSince === null
    ? []
    : [
        {
          key: monitor.id,
          line: `Axiom monitor ${JSON.stringify(monitor.name)} triggered at ${firingSince}`,
        },
      ];
}
