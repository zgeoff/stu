import type { Fault } from '@stu/model';
import { match } from 'ts-pattern';
import { formatAlertLine, isTrustedRule } from './format-alert-line.ts';
import { isWatchedBy } from './is-watched-by.ts';
import type { GrafanaAlert, RuleBook } from './types.ts';

// The watches that turn the alert list into faults, one per alert.
export type AlertWatch = 'path' | 'owner' | 'agent-backstop' | 'agent';

// An agent alert this old has outlived the boxxy item that should have fixed it.
const BACKSTOP_AFTER_MS = 6 * 60 * 60_000;

export interface AlertFaultOptions {
  readonly atMs: number;

  // the agent watch reports only alerts that started after this; null: every alert, on a first run
  readonly startedAfterMs: number | null;

  // Grafana's rules, which place each alert in its folder
  readonly rules: RuleBook;

  // the folders whose alerts stu hears in full
  readonly trustedFolders: ReadonlySet<string>;
}

export function pickAlertFaults(
  watch: AlertWatch,
  alerts: readonly GrafanaAlert[],
  options: AlertFaultOptions,
): Fault[] {
  const watched = alerts.filter((alert) =>
    isWatchedBy(watch, {
      labels: alert.labels,
      folder: getRule(alert, options)?.folder ?? null,
    }),
  );

  const formatLine = (alert: GrafanaAlert, lead: string) =>
    formatAlertLine(alert, getRule(alert, options), options.trustedFolders, lead);

  return match(watch)
    .with('path', 'owner', () =>
      watched.map((alert) => ({
        key: formatInstanceKey(alert, options),
        line: formatLine(
          alert,
          `${getAlertName(alert, options)} has fired since ${alert.startsAt}`,
        ),
      })),
    )
    .with('agent-backstop', () =>
      watched
        .filter((alert) => options.atMs - toStartMs(alert) > BACKSTOP_AFTER_MS)
        .map((alert) => ({
          key: formatInstanceKey(alert, options),
          line: formatLine(
            alert,
            `${getAlertName(alert, options)} has fired for over 6 hours, since ${alert.startsAt}, and no agent has cleared it`,
          ),
        })),
    )
    .with('agent', () =>
      watched
        .filter(
          (alert) => options.startedAfterMs === null || toStartMs(alert) > options.startedAfterMs,
        )
        .map((alert) => ({
          key: `${formatInstanceKey(alert, options)}/${alert.startsAt}`,
          line: formatLine(
            alert,
            `${getAlertName(alert, options)} started firing at ${alert.startsAt}`,
          ),
          isNotice: true as const,
        })),
    )
    .exhaustive();
}

function getRule(alert: GrafanaAlert, options: AlertFaultOptions) {
  return options.rules.get(alert.labels['__alert_rule_uid__'] ?? '');
}

// Grafana's fingerprint names the instance, so two instances of one rule are two faults.
function formatInstanceKey(alert: GrafanaAlert, options: AlertFaultOptions): string {
  const isTrusted = isTrustedRule(getRule(alert, options), options.trustedFolders);

  return `${isTrusted ? getAlertName(alert, options) : 'untrusted'}/${alert.fingerprint}`;
}

// The author of a rule in a folder stu-watch doesn't trust wrote its name too.
function getAlertName(alert: GrafanaAlert, options: AlertFaultOptions): string {
  if (!isTrustedRule(getRule(alert, options), options.trustedFolders)) {
    return 'an alert';
  }

  return alert.labels['alertname'] ?? 'an alert with no alertname';
}

function toStartMs(alert: GrafanaAlert): number {
  return Temporal.Instant.from(alert.startsAt).epochMilliseconds;
}
