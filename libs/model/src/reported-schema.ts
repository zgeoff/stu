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

// The format the watcher writes. A file with no version comes from a watcher before notices and
// lastSeen, and reads as this format with neither: each is optional in both.
export const REPORTED_VERSION = 2;
const KEYS_SCHEMA = z.array(z.string().min(1));

// What the watcher has told stu, and no more than stops a repeat. The version stays in the file.
export const REPORTED_SCHEMA = z
  .object({
    version: z.literal(REPORTED_VERSION).optional(),

    // key: `<check id>:<fault key>`, or the bare check id for its cannot-run fault
    faults: z.record(z.string(), REPORTED_FAULT_SCHEMA),

    // check id → ISO time of its last run
    lastRun: z.record(z.string(), z.iso.datetime()),

    // check id → ISO time of the check's last run that returned its faults. A check with no such run
    // has no entry, or null.
    lastSeen: z.record(z.string(), z.iso.datetime().nullable()).optional(),

    // Present while atc takes no message, with the ISO time that began. The send key is the summary's,
    // and null until the silence is long enough to owe stu one.
    silence: z
      .object({
        since: z.iso.datetime(),
        sendKey: z.string().min(1).nullable(),

        // the send keys of the summary's parts that atc took, so a later run sends only the rest
        partsTaken: KEYS_SCHEMA.optional(),

        // the keys of the faults in those parts, so a later run sends the other faults first
        faultsTold: KEYS_SCHEMA.optional(),
      })
      .optional(),
  })
  .transform((file) => {
    const { version: _, ...reported } = file;

    return reported;
  });

export type Reported = z.output<typeof REPORTED_SCHEMA>;
