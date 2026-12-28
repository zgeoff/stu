// One message for the notices a check opened in one run.
export function formatNoticeMessage(check: string, lines: readonly string[]): string {
  const [only] = lines;

  if (lines.length === 1 && only !== undefined) {
    return `NOTICE ${check}: ${only}`;
  }

  return [`NOTICE ${check}, ${lines.length} of them:`, ...lines.map((line) => `- ${line}`)].join(
    '\n',
  );
}
