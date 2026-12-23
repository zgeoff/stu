import type { Fault, UnseenFault } from '@stu/model';

export interface MonitorRun {
  // RFC 3339, with an offset
  readonly timestamp: string;

  // the alert state after the run, or error when the run failed
  readonly state: 'open' | 'closed' | 'error';
  readonly run: { readonly runId: string };
}

export interface RunMonitor {
  readonly id: string;
  readonly name: string;
}

// What a monitor's newest run says about it. A run of a grouped monitor has one item for each group,
// and one open group is enough to fire.
export function pickRunFaults(
  monitor: RunMonitor,
  items: readonly MonitorRun[],
): (Fault | UnseenFault)[] {
  const [newestItem] = items.toSorted((left, right) => toEpochMs(right) - toEpochMs(left));
  const newestRun = items.filter((item) => item.run.runId === newestItem?.run.runId);
  const open = newestRun.find((item) => item.state === 'open');
  const name = JSON.stringify(monitor.name);

  if (open !== undefined) {
    return [{ key: monitor.id, line: `Axiom monitor ${name} is firing as of ${open.timestamp}` }];
  }

  if (newestRun.length > 0 && newestRun.every((item) => item.state === 'closed')) {
    return [];
  }

  const reason =
    newestRun.length === 0 ? 'Axiom lists no recent run of it' : 'its newest run failed';

  return [
    { key: monitor.id, isUnseen: true },
    {
      key: `${monitor.id}:unseen`,
      line: `cannot see whether Axiom monitor ${name} is firing: ${reason}`,
    },
  ];
}

function toEpochMs(item: MonitorRun): number {
  return Temporal.Instant.from(item.timestamp).epochMilliseconds;
}
