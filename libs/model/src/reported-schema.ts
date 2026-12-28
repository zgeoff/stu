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

// One message of a summary, saved before its first send and resent as it is until atc takes it.
const SUMMARY_PART_SCHEMA = z.object({
  text: z.string().min(1),
  sendKey: z.string().min(1),

  // the keys of the faults the text lists
  faults: KEYS_SCHEMA,

  // true: the text says that every fault the summary doesn't list has cleared
  isLast: z.boolean(),
});

export type SummaryPart = z.output<typeof SUMMARY_PART_SCHEMA>;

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

        // the keys of the faults in the parts atc took, so no later part lists them again
        faultsTold: KEYS_SCHEMA.optional(),

        // Present in a summary that an earlier version began. That version could lose a listed fault
        // from this file, so the last part names each fault still told as open.
        partsTaken: KEYS_SCHEMA.optional(),

        // the part that atc hasn't taken, or that it took with its reply lost
        pending: SUMMARY_PART_SCHEMA.optional(),
      })
      .optional(),
  })
  .transform((file) => {
    const { version: _, ...reported } = file;

    return reported;
  });

export type Reported = z.output<typeof REPORTED_SCHEMA>;
