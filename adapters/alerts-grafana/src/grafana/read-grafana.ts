import { toSettledResult } from '@zgeoff/std';
import type { z } from 'zod';
import type { GrafanaRead, GrafanaSource } from '../types.ts';

export interface GrafanaRequest {
  // such as /api/annotations
  readonly path: string;
  readonly query: URLSearchParams;

  // what the answer holds, for a reason that reaches stu, such as "the alert list"
  readonly what: string;
}

// No reason quotes the URL, the token or the body: the watcher sends it to stu.
export async function readGrafana<Schema extends z.ZodType>(
  source: GrafanaSource,
  read: GrafanaRequest,
  schema: Schema,
): Promise<GrafanaRead<z.output<Schema>>> {
  const deadline = new AbortController();
  const settled = new AbortController();

  // the watcher's clock fires the deadline, so a test that moves the clock times the request out
  const timer = runDeadline(source, settled.signal, deadline);

  try {
    return await requestGrafana(source, read, schema, deadline.signal);
  } finally {
    settled.abort();

    await timer;
  }
}

const REQUEST_TIMEOUT_MS = 15_000;

async function runDeadline(
  source: GrafanaSource,
  settled: AbortSignal,
  deadline: AbortController,
): Promise<void> {
  await source.clock.sleep(REQUEST_TIMEOUT_MS, settled);

  if (!settled.aborted) {
    deadline.abort(new DOMException('Grafana took too long', 'TimeoutError'));
  }
}

async function requestGrafana<Schema extends z.ZodType>(
  source: GrafanaSource,
  read: GrafanaRequest,
  schema: Schema,
  signal: AbortSignal,
): Promise<GrafanaRead<z.output<Schema>>> {
  const url = new URL(`${source.base}${read.path}?${read.query.toString()}`);

  const response = await source
    .fetch(url, {
      headers: { authorization: `Bearer ${source.token}`, accept: 'application/json' },
      signal,
    })
    .catch((error: unknown) => error);

  if (!(response instanceof Response)) {
    return {
      kind: 'unread',
      reason: `Grafana gave no answer for ${read.what} (${toErrorName(response)})`,
    };
  }

  if (!response.ok) {
    // the status says what went wrong, so a body that fails as it's dropped changes nothing
    await toSettledResult(response.body?.cancel() ?? Promise.resolve());

    return {
      kind: 'unread',
      reason: `Grafana answered ${response.status} for ${read.what}`,
    };
  }

  const body: unknown = await response.json().catch(() => null);

  const parsed = schema.safeParse(body);

  return parsed.success
    ? { kind: 'read', value: parsed.data }
    : { kind: 'unread', reason: `Grafana's answer for ${read.what} can't be read` };
}

function toErrorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown error';
}
