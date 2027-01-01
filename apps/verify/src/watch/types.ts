// What the stand-in Grafana holds for one pass of the watcher: an owner alert firing beside a fresh
// Heartbeat alert, an agent alert that started a minute ago or seven hours ago beside it, the
// Heartbeat alert alone, or no answer but a 503 from the proxy in front of it.
export type StandInGrafana = 'firing' | 'agent-new' | 'agent-old' | 'clear' | 'down';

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
