import { z } from 'zod';

// One short line that says why something threw, for a message to stu.
export function formatReason(error: unknown): string {
  return (toErrorText(error).split('\n')[0] ?? '').slice(0, 200);
}

// A zod error's message is its issues as multi-line JSON, whose first line names nothing.
function toErrorText(error: unknown): string {
  if (error instanceof z.ZodError) {
    return error.issues
      .map((issue) => `${issue.path.join('.') || 'params'}: ${issue.message}`)
      .join('; ');
  }

  return error instanceof Error ? error.message : String(error);
}
