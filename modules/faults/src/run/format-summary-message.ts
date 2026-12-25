import type { Reported } from '@stu/model';

export function formatSummaryMessage(reported: Reported, since: string): string {
  const lines = Object.entries(reported.faults)
    .filter(([, fault]) => fault.isNotice !== true)
    .map(([key, fault]) => `- ${key} (failing since ${fault.since}): ${fault.line}`);

  const broken = lines.length === 0 ? 'Nothing is broken now.' : 'Broken now:';

  return [
    `SUMMARY you may have missed messages from stu-watch since ${since}. Every fault not listed here has cleared. ${broken}`,
    ...lines,
  ].join('\n');
}
