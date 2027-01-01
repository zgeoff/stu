import { join } from 'node:path';
import { REPORTED_SCHEMA } from '@stu/model';
import { readReported } from '@stu/state-file';
import { createWringer, local } from '@wringer/core';
import type { LaunchPlan, Wringer } from '@wringer/core';
import { systemClock } from '@zgeoff/std';
import { z } from 'zod';
import { checkDaemon } from './daemon/check-daemon.ts';
import { INBOX_MESSAGE_SCHEMA, readInbox } from './inbox/read-inbox.ts';
import { openRunAtc } from './run/open-run-atc.ts';
import { RUN_ENDPOINTS_SCHEMA } from './run/run-endpoints-schema.ts';
import { REPORTED_FILE } from './watch/build-watch-config.ts';
import { runWatch } from './watch/run-watch.ts';
import { serveStandInGrafana } from './watch/serve-stand-in-grafana.ts';
import { STAND_IN_GRAFANA_SCHEMA } from './watch/stand-in-grafana-schema.ts';
import type { ListenHTTP } from './watch/types.ts';

export function createVerifyRegistry(): Wringer {
  return createWringer({ name: 'stu-verify' })
    .target('local', {
      mode: 'launch',
      access: 'read-write',
      host: local(),
      launch: createLaunchPlan,
    })
    .action({
      name: 'run-watch',
      summary:
        "Run the watcher once, with one tcp check on the run's probe port, while that port is closed or open, and three alerts-grafana checks on a stand-in Grafana that holds a firing owner alert, a new or a 7-hour-old agent alert, or only its Heartbeat, or which is down",
      effect: 'write',
      targets: ['local'],
      input: z.strictObject({
        port: z.enum(['closed', 'open']),
        grafana: STAND_IN_GRAFANA_SCHEMA.default('clear'),
      }),
      data: z.strictObject({ stdout: z.string() }),
      timeoutMs: 60_000,
      run: (input, ctx) =>
        runWatch(ctx, {
          port: input.port,
          grafana: input.grafana,
          path: process.env['PATH'] ?? '',
          serveGrafana: (scenario, port) =>
            serveStandInGrafana(listenHTTP, systemClock, scenario, port),
        }),
    })
    .command({
      path: ['inbox'],
      summary: "Read every message on the run's inbox session, oldest first",
      effect: 'read',
      args: z.strictObject({}),
      data: z.strictObject({ messages: z.array(INBOX_MESSAGE_SCHEMA) }),
      run: (_args, ctx) => {
        const run = RUN_ENDPOINTS_SCHEMA.parse(ctx.endpoints);

        return readInbox(openRunAtc(run.socket), run.session);
      },
    })
    .command({
      path: ['reported'],
      summary:
        "Read the watcher's reported file in the run's folder: each fault it holds, and each check's last run",
      effect: 'read',
      args: z.strictObject({}),
      data: REPORTED_SCHEMA,
      run: (_args, ctx) => {
        const run = RUN_ENDPOINTS_SCHEMA.parse(ctx.endpoints);

        return readReported(join(run.root, REPORTED_FILE));
      },
    })
    .check({
      name: 'daemon',
      targets: ['local'],
      input: z.strictObject({}),
      data: z.strictObject({ socket: z.string(), session: z.string() }),
      timeoutMs: 10_000,
      run: (_input, ctx) => {
        const run = RUN_ENDPOINTS_SCHEMA.parse(ctx.endpoints);

        return checkDaemon(openRunAtc(run.socket), run);
      },
    })
    .feature({
      name: 'fault-messages',
      summary: 'stu hears once when a fault opens and once when it clears, through atc',
      area: 'Faults',
    })
    .feature({
      name: 'check-kinds',
      summary:
        'Each check in the config looks at one thing, on its own interval, and names what it finds',
      area: 'Checks',
    })
    .feature({
      name: 'secret-params',
      summary:
        "A check's op:// params reach its kind as values from 1Password, masked in every message (can't be driven: run-watch writes no op:// param)",
      area: 'Checks',
    })
    .build();
}

function createLaunchPlan(): LaunchPlan {
  return {
    command: [process.execPath, join(import.meta.dir, 'start-local-daemon.ts')],
    ready: (line) => (line['event'] === 'ready' ? RUN_ENDPOINTS_SCHEMA.parse(line) : null),
  };
}

// Serves the stand-in Grafana with Bun's HTTP server, which throws when the port is taken.
function listenHTTP(...[port, answer]: Parameters<ListenHTTP>): ReturnType<ListenHTTP> {
  const server = Bun.serve({ hostname: '127.0.0.1', port, fetch: answer });

  return { stop: () => server.stop(true) };
}
