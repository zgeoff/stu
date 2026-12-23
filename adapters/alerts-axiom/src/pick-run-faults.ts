import type { Fault, UnseenFault } from '@stu/model';

export interface MonitorRun {
  // RFC 3339, with an offset
  readonly timestamp: string;

  // the alert state after the run, or error when the run failed
  readonly state: 'open' | 'closed' | 'error';
}

export interface RunMonitor {
  readonly id: string;
  readonly name: string;
}

// What a monitor's runs say about it now. A run of a grouped monitor has one item for each group,
// all at the same time, and one open group is enough to fire.
export function pickRunFaults(
  monitor: RunMonitor,
  runs: readonly MonitorRun[],
): (Fault | UnseenFault)[] {
  const newestMs = Math.max(...runs.map((run) => toEpochMs(run)));
  const newest = runs.filter((run) => toEpochMs(run) === newestMs);
  const open = newest.find((run) => run.state === 'open');
  const name = JSON.stringify(monitor.name);

  if (open !== undefined) {
    return [
      {
        key: monitor.id,
        line: `Axiom monitor ${name}, which has no notifier, is firing as of ${open.timestamp}`,
      },
    ];
  }

  if (newest.length > 0 && newest.every((run) => run.state === 'closed')) {
    return [];
  }

  const reason = newest.length === 0 ? 'Axiom lists no run of it' : 'its newest run failed';

  return [
    { key: monitor.id, isUnseen: true },
    {
      key: `${monitor.id}:unseen`,
      line: `cannot see whether Axiom monitor ${name} is firing: it has no notifier, and ${reason}`,
    },
  ];
}

function toEpochMs(run: MonitorRun): number {
  return Temporal.Instant.from(run.timestamp).epochMilliseconds;
}
