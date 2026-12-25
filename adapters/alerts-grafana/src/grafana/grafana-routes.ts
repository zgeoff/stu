// The Grafana endpoints the kind reads, which its stub Grafana serves too.
export const GRAFANA_ROUTES = {
  // the firing alerts, through Grafana's Alertmanager-compatible API
  alertList: '/api/alertmanager/grafana/api/v2/alerts',

  // the alert rules and their folders, through Grafana's Prometheus-compatible API
  ruleList: '/api/prometheus/grafana/api/v1/rules',

  // the alert state history, which Grafana's default backend keeps as annotations
  stateHistory: '/api/annotations',
} as const;
