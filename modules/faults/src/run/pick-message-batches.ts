// atc refuses a request past a mebibyte, so the lines of one message, such as one check's notices or
// a summary's faults, share it only up to these limits. A clipped character takes at most three bytes
// in JSON, so a batch stays under 800,000 bytes, unless one line alone passes the limit.
const LINES_PER_MESSAGE = 50;
const CHARS_PER_MESSAGE = 256_000;

// The batch of each line, in order.
export function pickMessageBatches(lines: readonly string[]): number[] {
  const batches: number[] = [];
  let batch = 0;
  let count = 0;
  let chars = 0;

  for (const line of lines) {
    if (count === LINES_PER_MESSAGE || (count > 0 && chars + line.length > CHARS_PER_MESSAGE)) {
      batch += 1;
      count = 0;
      chars = 0;
    }

    batches.push(batch);

    count += 1;
    chars += line.length;
  }

  return batches;
}
