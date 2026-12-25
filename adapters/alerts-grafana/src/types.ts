import type { FetchHTTP } from '@stu/model';

export interface GrafanaSource {
  readonly fetch: FetchHTTP;

  // Grafana's URL without a trailing slash
  readonly base: string;
  readonly token: string;
}

// One firing alert from Grafana's alert list, which follows Alertmanager's v2 API.
export interface GrafanaAlert {
  readonly labels: Readonly<Record<string, string>>;
  readonly annotations: Readonly<Record<string, string>>;

  // Grafana's hash of the labels, which names the alert instance
  readonly fingerprint: string;

  // ISO time the alert began firing, after its pending period
  readonly startsAt: string;

  // the rule in Grafana
  readonly generatorURL?: string | undefined;
}

// One change of an alert instance's state, from Grafana's state history.
export interface StateChange {
  readonly id: number;

  // the rule's id
  readonly alertID: number;

  // epoch ms of the evaluation that changed the state
  readonly timeMs: number;
  readonly previous: string;
  readonly current: string;

  // the instance's labels, as Grafana tags them: name:value
  readonly tags: readonly string[];
}

// down: Grafana gave no answer, or failed on its own side, which the heartbeat check reports
export type GrafanaRead<Value> =
  | { readonly kind: 'read'; readonly value: Value }
  | { readonly kind: 'unread'; readonly reason: string; readonly isDown: boolean };
