import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { WringerError } from '@wringer/core';
import type { DriveContext } from '@wringer/core';
import { RUN_ENDPOINTS_SCHEMA } from '../run/run-endpoints-schema.ts';
import { buildWatchCommand } from './build-watch-command.ts';
import { buildWatchConfig } from './build-watch-config.ts';
import type { ServeGrafana, StandInGrafana } from './types.ts';

const WATCH_MAIN = join(import.meta.dir, '..', '..', '..', 'watch', 'src', 'main.ts');

export interface WatchPass {
  readonly port: 'closed' | 'open';

  // what the stand-in Grafana the alerts-grafana checks read holds for this pass
  readonly grafana: StandInGrafana;

  // the PATH the watcher runs with, which finds `bun`
  readonly path: string;
  readonly serveGrafana: ServeGrafana;
}

export async function runWatch(ctx: DriveContext, pass: WatchPass): Promise<{ stdout: string }> {
  const run = RUN_ENDPOINTS_SCHEMA.parse(ctx.endpoints);
  const probePort = Number(run.probePort);
  const configPath = join(run.root, 'stu-watch.config.json');

  const grafana = await pass.serveGrafana(pass.grafana, Number(run.grafanaPort));

  let listener: Bun.TCPSocketListener | null = null;

  try {
    await writeFile(
      configPath,
      JSON.stringify(
        buildWatchConfig(run.session, {
          probePort,
          grafanaPort: grafana.port,
        }),
      ),
    );

    const command = buildWatchCommand(run, {
      path: pass.path,
      main: WATCH_MAIN,
      configPath,
    });

    listener =
      pass.port === 'open'
        ? Bun.listen({
            hostname: '127.0.0.1',
            port: probePort,
            socket: {
              data: (socket) => {
                socket.end();
              },
            },
          })
        : null;

    const result = await ctx.exec(command);

    if (result.exitCode !== 0) {
      throw new WringerError('check-failed', {
        message: `the watcher exited ${String(result.exitCode)}`,
        data: { stdout: result.stdout, stderr: result.stderr },
      });
    }

    return { stdout: result.stdout.trim() };
  } finally {
    listener?.stop(true);

    await grafana.stop();
  }
}
