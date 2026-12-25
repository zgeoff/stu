// What the stand-in Grafana holds for one pass of the watcher: an owner alert firing beside a fresh
// Heartbeat alert, the Heartbeat alert alone, or no answer but a 503 from the proxy in front of it.
export type StandInGrafana = 'firing' | 'clear' | 'down';

// A stand-in Grafana that serves for one pass, on a loopback port other than the probe port.
export interface GrafanaServer {
  readonly port: number;
  stop: () => Promise<void>;
}

export type ServeGrafana = (scenario: StandInGrafana, probePort: number) => Promise<GrafanaServer>;
