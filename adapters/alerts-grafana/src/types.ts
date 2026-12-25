import type { FetchHTTP } from '@stu/model';
import type { Clock } from '@zgeoff/std';

export interface GrafanaSource {
  readonly fetch: FetchHTTP;

  // the watcher's clock, which times each request out
  readonly clock: Pick<Clock, 'sleep'>;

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

  // the rule's UID, which names it in Grafana's rule list
  readonly alertUID?: string | undefined;

  // epoch ms of the evaluation that changed the state
  readonly timeMs: number;
  readonly previous: string;
  readonly current: string;

  // the instance's labels, as Grafana tags them: name:value
  readonly tags: readonly string[];
}

export type GrafanaRead<Value> =
  | { readonly kind: 'read'; readonly value: Value }
  | { readonly kind: 'unread'; readonly reason: string };

// One alert rule from Grafana's rule list.
export interface GrafanaRule {
  readonly uid: string;
  readonly name: string;

  // the rule's folder: its title, or its path when the folder sits in another
  readonly folder: string;
  readonly folderUID: string;
  readonly labels: Readonly<Record<string, string>>;

  // the annotations as the rule's author wrote them, before Grafana fills in any value
  readonly annotations: Readonly<Record<string, string>>;
}

// A rule as the watches see it, by its UID.
export interface BookedRule {
  readonly name: string;

  // the folder's title, or its path; null when two folders Grafana holds share it
  readonly folder: string | null;

  // the folder's UID, which no other folder holds
  readonly folderUID: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly annotations: Readonly<Record<string, string>>;
}

export type RuleBook = ReadonlyMap<string, BookedRule>;

// What one read of a Grafana gives every check of a run: its firing alerts and its rules.
export interface GrafanaView {
  readonly alerts: readonly GrafanaAlert[];
  readonly rules: RuleBook;
}

// What a watch selects an alert or a history episode by: its labels, and its rule's folder, which is
// null when Grafana's rule list doesn't place it.
export interface AlertFacts {
  readonly labels: Readonly<Record<string, string>>;
  readonly folder: string | null;
}

// The watches of the alerts-grafana kind, from the stu watcher's table in the observability design.
export type GrafanaWatch = 'path' | 'owner' | 'agent-backstop' | 'agent' | 'heartbeat' | 'missed';
