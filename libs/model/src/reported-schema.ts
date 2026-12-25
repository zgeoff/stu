import { z } from 'zod';

const FAULT_FIELDS = {
  check: z.string(),

  // the text sent, kept so a resend carries the same text
  line: z.string(),

  // ISO time the fault opened; part of its idempotency keys
  since: z.iso.datetime(),

  // present on a notice, which stu hears of once and never hears a recovery of
  isNotice: z.literal(true).optional(),
};

// owed: the send this key still owes stu, with its idempotency key, stored before its first try.
// null: stu is up to date, and no key is held.
const REPORTED_FAULT_SCHEMA = z.union([
  z.object({ ...FAULT_FIELDS, owed: z.enum(['open', 'clear']), sendKey: z.string().min(1) }),
  z.object({ ...FAULT_FIELDS, owed: z.null(), sendKey: z.null() }),
]);

export type ReportedFault = z.output<typeof REPORTED_FAULT_SCHEMA>;

// What the watcher has told stu, and no more than stops a repeat.
export const REPORTED_SCHEMA = z.object({
  // key: `<check id>:<fault key>`, or the bare check id for its cannot-run fault
  faults: z.record(z.string(), REPORTED_FAULT_SCHEMA),

  // check id → ISO time of its last run
  lastRun: z.record(z.string(), z.iso.datetime()),

  // check id → ISO time of the check's last run that returned its faults, or null when none has.
  // Present only for a check whose last run threw or ran blind; otherwise its last run gives it.
  lastSeen: z.record(z.string(), z.iso.datetime().nullable()).optional(),

  // Present while atc takes no message, with the ISO time that began. The send key is the summary's,
  // and null until the silence is long enough to owe stu one.
  silence: z.object({ since: z.iso.datetime(), sendKey: z.string().min(1).nullable() }).optional(),
});

export type Reported = z.output<typeof REPORTED_SCHEMA>;
