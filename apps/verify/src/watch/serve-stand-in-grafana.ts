import { answerStubGrafana } from '@stu/alerts-grafana/test-utils/answer-stub-grafana';
import type { Clock } from '@zgeoff/std';
import { buildStandInGrafana } from './build-stand-in-grafana.ts';
import type { GrafanaServer, StandInGrafana } from './types.ts';

// Serves the stand-in Grafana on a loopback port the OS picks. The daemon frees the probe port at
// `up`, so the OS can hand it out again: a Grafana on it would answer the closed pass's tcp probe.
export async function serveStandInGrafana(
  clock: Clock,
  scenario: StandInGrafana,
  probePort: number,
): Promise<GrafanaServer> {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request) => answerStubGrafana(buildStandInGrafana(scenario, clock.now()), request),
  });

  if (server.port === probePort) {
    // Bind the next server before freeing this one, so the OS can't pick the probe port again.
    const again = await serveStandInGrafana(clock, scenario, probePort);

    await server.stop(true);

    return again;
  }

  return { port: server.port ?? 0, stop: () => server.stop(true) };
}
