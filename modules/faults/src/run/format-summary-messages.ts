import type { Reported } from '@stu/model';
import { pickMessageBatches } from './pick-message-batches.ts';

// The summary of a long silence, as one message for each batch of the faults open now. Each part
// names its place, so stu can tell when one is missing.
export function formatSummaryMessages(reported: Reported, since: string): string[] {
  const lines = Object.entries(reported.faults)
    .filter(([, fault]) => fault.isNotice !== true)
    .map(([key, fault]) => `- ${key} (failing since ${fault.since}): ${fault.line}`);

  const lead = `SUMMARY you may have missed messages from stu-watch since ${since}. Every fault not listed here has cleared.`;

  if (lines.length === 0) {
    return [`${lead} Nothing is broken now.`];
  }

  const batches = pickMessageBatches(lines);
  const count = (batches.at(-1) ?? 0) + 1;

  return Array.from({ length: count }, (_, index) => {
    const part = count === 1 ? '' : ` (part ${index + 1} of ${count})`;

    return [
      `${lead} Broken now${part}:`,
      ...lines.filter((_line, at) => batches[at] === index),
    ].join('\n');
  });
}
