import type { DaemonProcedures } from '@atcx/contract';

// One thing a check sees wrong now. The key is stable within its check, such as "/home" or a
// session id, so the same fault on the next run matches it.
export interface Fault {
  readonly key: string;

  // one line for a person, sent as written
  readonly line: string;

  // true: something that happened, such as an alert that fired and cleared. stu hears of it once,
  // and hears nothing when the check stops returning it.
  readonly isNotice?: true;
}

// A fault the check can't see now, so can't tell whether it is over. One that is open stays open, and
// one that isn't open sends nothing.
export interface UnseenFault {
  readonly key: string;
  readonly isUnseen: true;
}

// The check can't look now, and another check tells stu why, such as a heartbeat check that reports
// the source it reads as down. Every fault of the check stays as it is, and nothing opens.
export interface BlindRun {
  readonly isBlind: true;

  // the fault key the other check reports the cause under, and the reason the check gives stu when
  // no other check holds that fault, such as a heartbeat check that wasn't due
  readonly cause: { readonly key: string; readonly reason: string };
}

export type KindResult = readonly (Fault | UnseenFault)[] | BlindRun;

export interface KindContext {
  // the time of the run
  readonly at: Temporal.Instant;

  // the time of the check's last run that returned its faults, or null before its first
  readonly lastSeenAt: Temporal.Instant | null;
}

// A check kind: from its params to the faults it sees now, and the keys it can't see. It throws when
// it cannot look at all.
export interface Kind {
  (params: Readonly<Record<string, unknown>>, context: KindContext): Promise<KindResult>;

  // Throws on a param that is wrong whatever its secrets hold. The watcher calls it before it reads
  // the check's secrets, so a secret that can't be read never hides the param's error from stu.
  readonly checkParams?: (params: Readonly<Record<string, unknown>>) => void;
}

export type KindTable = Readonly<Record<string, Kind>>;

export interface OwedMessage {
  readonly text: string;
  readonly idempotencyKey: string;
}

// rekey: atc will never run anything under the key, so the send needs a new one. failed: atc may
// hold the message, and a resend under the same key settles it.
export type SendOutcome =
  | { readonly kind: 'sent' }
  | { readonly kind: 'rekey'; readonly reason: string }
  | { readonly kind: 'failed'; readonly reason: string };

export interface Notifier {
  readonly send: (message: OwedMessage) => Promise<SendOutcome>;
}

// A notifier kind: from the params of the config's notify block to the notifier. It throws on
// params it cannot use.
export type MakeNotifier = (params: Readonly<Record<string, unknown>>) => Notifier;

export type NotifierTable = Readonly<Record<string, MakeNotifier>>;

export type HTTPAnswer =
  | { readonly kind: 'answered'; readonly status: number }
  | { readonly kind: 'unreached'; readonly reason: string };

export interface ProbeOptions {
  readonly timeoutMs: number;
}

export interface NetPort {
  readonly probeTCP: (host: string, port: number, options: ProbeOptions) => Promise<boolean>;
  readonly readHTTP: (url: string, options: ProbeOptions) => Promise<HTTPAnswer>;
}

export interface HostPort {
  readonly readMeminfo: () => Promise<string>;
  readonly readMemoryPressure: () => Promise<string>;

  // `df -P -k` output for the paths
  readonly readDiskUsage: (paths: readonly string[]) => Promise<string>;
}

// The procedures of atc's published contract, as a client calls them, without the event stream:
// of `events`, only the paged `read` is a plain call.
export type AtcProcedures = Omit<DaemonProcedures, 'events'> & {
  readonly events: Pick<DaemonProcedures['events'], 'read'>;
};

// The atc procedures that read and change nothing.
export interface AtcReadProcedures {
  readonly session: Pick<AtcProcedures['session'], 'list' | 'get'>;
  readonly message: Pick<AtcProcedures['message'], 'get'>;
  readonly events: Pick<AtcProcedures['events'], 'read'>;
}

// unreached: no daemon answered, so the call may not have reached atc at all
export type AtcAnswer =
  | { readonly kind: 'answered'; readonly body: unknown }
  | {
      readonly kind: 'refused';
      readonly code: string;
      readonly data: Readonly<Record<string, unknown>>;
    }
  | { readonly kind: 'unreached'; readonly reason: string };

// Read-only access to atc: a package that holds only this port cannot send a message. The call
// gets atc's read procedures, and its answer comes back as the body of an answered call.
export interface AtcReader {
  readonly read: (call: (procedures: AtcReadProcedures) => Promise<unknown>) => Promise<AtcAnswer>;
}

export interface SessionSnapshot {
  readonly id: string;
  readonly name: string;
  readonly state: 'idle' | 'working' | 'blocked' | 'done' | 'error' | 'exited';
  readonly desired: 'run' | 'sleep' | 'stop';
  readonly harness: 'running' | 'suspended' | 'exited';

  // epoch ms of the session's last output or input
  readonly lastActivityAt: number;
}

export interface SessionsPort {
  readonly listSessions: () => Promise<readonly SessionSnapshot[]>;

  // the epoch ms at which something from outside, such as a message, last reached the session's queue
  // or the session: the newest few
  readonly readArrivalTimes: (sessionID: string) => Promise<readonly number[]>;
}

export interface ProgramRunOptions {
  // the program's whole environment: it inherits nothing from the watcher's
  readonly env: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
}

// A program's exit code and stdout. The result has no stderr, so no caller can quote what a program
// echoes there, such as a secret it was given.
export interface ProgramResult {
  readonly code: number;
  readonly stdout: string;
}

export type RunProgram = (
  argv: readonly [string, ...string[]],
  options: ProgramRunOptions,
) => Promise<ProgramResult>;

// unread: the reason names neither the reference nor any secret, because it reaches stu.
export type SecretAnswer =
  | { readonly kind: 'read'; readonly value: string }
  | { readonly kind: 'unread'; readonly reason: string };

export interface SecretsPort {
  // the value of a secret reference, such as op://<vault_id>/<item_id>/credential
  readonly readSecret: (reference: string) => Promise<SecretAnswer>;
}

// The global fetch, narrowed to the one form the alert and quota kinds call.
export type FetchHTTP = (url: URL, init: RequestInit) => Promise<Response>;
