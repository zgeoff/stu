import { createHash } from 'node:crypto';
import type { Reported, SummaryPart } from '@stu/model';
import invariant from 'tiny-invariant';
import { collectUntoldFaults } from '../state/collect-untold-faults.ts';
import type { FaultEntry } from '../state/collect-untold-faults.ts';
import { pickMessageBatches } from './pick-message-batches.ts';

// The summary replaces the recovery of a fault that came back before a part listed it, so each part
// tells stu how to see that recovery.
const CAME_BACK = 'A fault you heard of before its start time here had cleared and come back.';

// The file with the summary's next part in it, ready to send. A part atc hasn't taken stays as it is,
// because atc may have taken it with its reply lost, and drops a repeat only under the same key and
// text. The text gives its time, because the part can reach stu long after it was built.
export function pickSummaryPart(reported: Reported, at: string): Reported {
  const silence = reported.silence;

  invariant(silence !== undefined && silence.sendKey !== null, 'the silence owes no summary');

  if (silence.pending !== undefined) {
    return reported;
  }

  const untold = collectUntoldFaults(reported);
  const batches = pickMessageBatches(untold.map((entry) => formatFaultLine(entry)));
  const listed = untold.filter((_entry, index) => batches[index] === 0);
  const isLast = listed.length === untold.length;

  const lead = isLast
    ? `${formatCleared(silence, at)} ${formatBroken(silence, listed.length)}`
    : `More of this summary follows. ${CAME_BACK} Broken at ${at}:`;

  const text = [
    `SUMMARY you may have missed messages from stu-watch since ${silence.since}. ${lead}`,
    ...listed.map((entry) => formatFaultLine(entry)),
  ].join('\n');

  const hash = createHash('sha256').update(`${silence.sendKey}\n${text}`).digest('hex');

  const pending: SummaryPart = {
    text,
    sendKey: `stu-watch:${hash.slice(0, 32)}`,
    faults: listed.map(([key]) => key),
    isLast,
  };

  return { ...reported, silence: { ...silence, pending } };
}

function formatFaultLine(entry: FaultEntry): string {
  const [key, fault] = entry;

  return `- ${key} (failing since ${fault.since}): ${fault.line}`;
}

type Silence = NonNullable<Reported['silence']>;

// Only the last part speaks for the faults it leaves out: until then, a fault not listed yet may be
// open. An earlier version's part can have reached stu with no trace in the file, so the last part of
// a summary it began names each fault that stu may still take as open.
function formatCleared(silence: Silence, at: string): string {
  if (silence.partsTaken === undefined) {
    return `Every fault that no part of this summary lists had cleared by ${at}.`;
  }

  const told = silence.faultsTold ?? [];

  const except =
    told.length === 0 ? '' : `, except these, which an earlier part listed: ${told.join(', ')}`;

  return `Every fault not listed here had cleared by ${at}${except}.`;
}

function formatBroken(silence: Silence, listedCount: number): string {
  if (listedCount > 0) {
    return `${CAME_BACK} Broken then:`;
  }

  return (silence.faultsTold ?? []).length === 0
    ? 'Nothing was broken then.'
    : 'This last part lists none.';
}
