// The system's code of a failed file call, such as ENOSPC. The message is left out, because it can name
// a temp file that changes on every run.
export function formatErrorCode(error: unknown): string {
  return error instanceof Error && 'code' in error ? String(error.code) : 'no error code';
}
