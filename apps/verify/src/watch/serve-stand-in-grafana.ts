import { answerStubGrafana } from '@stu/alerts-grafana/test-utils/answer-stub-grafana';
import { WringerError } from '@wringer/core';
import type { Clock } from '@zgeoff/std';
import { buildStandInGrafana } from './build-stand-in-grafana.ts';
import type { GrafanaServer, ListenHTTP, StandInGrafana } from './types.ts';

// Serves the stand-in Grafana on the run's Grafana port, which `up` picked apart from the probe port.
// Every pass serves on the same port, so the Grafana checks' fault keys stay the same across passes.
export async function serveStandInGrafana(
  listen: ListenHTTP,
  clock: Clock,
  scenario: StandInGrafana,
  port: number,
): Promise<GrafanaServer> {
  const answer = (request: Request) =>
    answerStubGrafana(buildStandInGrafana(scenario, clock.now()), request);

  const server = await Promise.resolve()
    .then(() => listen(port, answer))
    .catch((error: unknown) => {
      throw new WringerError('check-failed', {
        message: `the stand-in Grafana can't serve on the run's Grafana port ${String(port)}; run \`up --restart\` for a run with free ports`,
        data: { error: error instanceof Error ? error.message : String(error) },
      });
    });

  return { port, stop: server.stop };
}
