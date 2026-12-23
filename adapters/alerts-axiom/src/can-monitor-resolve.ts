export interface MonitorTraits {
  readonly type: 'Threshold' | 'MatchEvent' | 'AnomalyDetection' | 'NewValues';
  readonly disabled?: boolean | undefined;
}

// A disabled monitor stops running, and a MatchEvent or NewValues monitor fires once per match or
// new value and never resolves, so each would hold a fault after its condition ends.
export function canMonitorResolve(monitor: MonitorTraits): boolean {
  return (
    monitor.disabled !== true &&
    (monitor.type === 'Threshold' || monitor.type === 'AnomalyDetection')
  );
}
