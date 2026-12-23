import type { Fault } from '@stu/model';

// What the watcher found out about one of its own files on this run. A run lists only the files it
// looked at, so a fault of a file it didn't look at stays open.
export interface OwnCheck {
  // holds a '.', which no check id in the config can
  readonly id: `stu-watch.${string}`;
  readonly fault: Fault | null;
}
