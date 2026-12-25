import type { z } from 'zod';
import type { GrafanaRead, GrafanaSource } from './types.ts';

const REQUEST_TIMEOUT_MS = 15_000;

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
  const url = new URL(`${source.base}${read.path}?${read.query.toString()}`);

  const response = await source
    .fetch(url, {
      headers: { authorization: `Bearer ${source.token}`, accept: 'application/json' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    .catch((error: unknown) => error);

  if (!(response instanceof Response)) {
    return {
      kind: 'unread',
      reason: `grafana gave no answer for ${read.what} (${toErrorName(response)})`,
      isDown: true,
    };
  }

  if (!response.ok) {
    await response.body?.cancel();

    return {
      kind: 'unread',
      reason: `grafana answered ${response.status} for ${read.what}`,
      isDown: response.status >= 500,
    };
  }

  const body: unknown = await response.json().catch(() => null);

  const parsed = schema.safeParse(body);

  return parsed.success
    ? { kind: 'read', value: parsed.data }
    : { kind: 'unread', reason: `grafana gave no readable ${read.what}`, isDown: false };
}

function toErrorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown error';
}
