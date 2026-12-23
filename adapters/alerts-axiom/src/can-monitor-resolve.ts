export interface MonitorTraits {
  readonly type: 'Threshold' | 'MatchEvent' | 'AnomalyDetection' | 'NewValues';
  readonly disabled?: boolean | undefined;
  readonly skipResolved?: boolean | undefined;
}

// These would hold a fault after their condition ends: a disabled monitor stops running, one that
// skips resolved notices sends none, and a MatchEvent or NewValues monitor never resolves.
export function canMonitorResolve(monitor: MonitorTraits): boolean {
  return (
    monitor.disabled !== true &&
    monitor.skipResolved !== true &&
    (monitor.type === 'Threshold' || monitor.type === 'AnomalyDetection')
  );
}
