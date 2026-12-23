import { z } from 'zod';
import { formatErrorCode } from '../own-files/format-error-code.ts';
import { UnknownNotifierError } from './unknown-notifier-error.ts';

// Why a config doesn't load, for a message to stu. A token can sit anywhere in a broken config, so the
// reason leaves out what a JSON parser or an unknown key would quote.
export function formatConfigReason(error: unknown): string {
  if (error instanceof SyntaxError) {
    return 'it is not valid JSON';
  }

  if (error instanceof z.ZodError) {
    return error.issues.map((issue) => formatIssue(issue)).join('; ');
  }

  if (error instanceof UnknownNotifierError) {
    return 'notify.kind names no notifier';
  }

  return `the file cannot be read (${formatErrorCode(error)})`;
}

function formatIssue(issue: z.core.$ZodIssue): string {
  const message = issue.code === 'unrecognized_keys' ? 'it has an unknown key' : issue.message;

  return `${issue.path.join('.') || 'config'}: ${message}`;
}
