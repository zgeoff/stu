import type { Reported, ReportedFault } from '@stu/model';
import { pickMessageBatches } from './pick-message-batches.ts';

export interface SummaryPart {
  readonly text: string;
  readonly faultKeys: readonly string[];

  // true: atc took a part with each of these faults before
  readonly isTold: boolean;
}

// The summary of a long silence, as one message for each batch of the faults open now. Each part
// names its place, so stu can tell when one is missing. The faults stu has heard of share no part
// with the rest, so a change among them leaves the other parts' faults where they are.
export function formatSummaryMessages(
  reported: Reported,
  since: string,
  faultsTold: readonly string[],
): SummaryPart[] {
  const lead = `SUMMARY you may have missed messages from stu-watch since ${since}. Every fault not listed here has cleared.`;
  const open = Object.entries(reported.faults).filter(([, fault]) => fault.isNotice !== true);
  const told = open.filter(([key]) => faultsTold.includes(key));
  const untold = open.filter(([key]) => !faultsTold.includes(key));

  if (open.length === 0) {
    return [{ text: `${lead} Nothing is broken now.`, faultKeys: [], isTold: false }];
  }

  const toldBatches = collectBatches(told);
  const batches = [...toldBatches, ...collectBatches(untold)];

  return batches.map((faults, index) => {
    const part = batches.length === 1 ? '' : ` (part ${index + 1} of ${batches.length})`;

    return {
      text: [`${lead} Broken now${part}:`, ...faults.map((entry) => formatFaultLine(entry))].join(
        '\n',
      ),
      faultKeys: faults.map(([key]) => key),
      isTold: index < toldBatches.length,
    };
  });
}

type FaultEntry = readonly [key: string, fault: ReportedFault];

function collectBatches(faults: readonly FaultEntry[]): FaultEntry[][] {
  const batches = pickMessageBatches(faults.map((entry) => formatFaultLine(entry)));

  return Array.from({ length: (batches.at(-1) ?? -1) + 1 }, (_, index) =>
    faults.filter((_fault, at) => batches[at] === index),
  );
}

function formatFaultLine(entry: FaultEntry): string {
  const [key, fault] = entry;

  return `- ${key} (failing since ${fault.since}): ${fault.line}`;
}
