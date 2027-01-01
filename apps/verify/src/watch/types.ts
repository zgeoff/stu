import type { z } from 'zod';
import type { STAND_IN_GRAFANA_SCHEMA } from './stand-in-grafana-schema.ts';

export type StandInGrafana = z.infer<typeof STAND_IN_GRAFANA_SCHEMA>;

// A stand-in Grafana that serves for one pass, on the run's Grafana port.
export interface GrafanaServer {
  readonly port: number;
  stop: () => Promise<void>;
}

export type ServeGrafana = (scenario: StandInGrafana, port: number) => Promise<GrafanaServer>;

// Serves HTTP on a loopback port, and throws when the port is taken.
export type ListenHTTP = (
  port: number,
  answer: (request: Request) => Response | Promise<Response>,
) => { stop: () => Promise<void> };
