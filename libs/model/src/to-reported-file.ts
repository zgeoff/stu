import { REPORTED_VERSION } from './reported-schema.ts';
import type { Reported } from './reported-schema.ts';

// The reported file's content, which names its format, so a later reader can tell it from an older one.
export function toReportedFile(reported: Reported): Reported & { readonly version: number } {
  return { version: REPORTED_VERSION, ...reported };
}
