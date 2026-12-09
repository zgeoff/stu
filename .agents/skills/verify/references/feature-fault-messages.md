# fault-messages

When a check fails, the watcher sends stu one message to say the fault opened. When the check passes
again, it sends one message to say the fault recovered. Between the two, each run sends nothing
about that fault. The messages reach stu's atc session from a local program named `stu-watch`.

## Sub-features

- open: a check that fails sends a message that starts with `FAULT`, names the check and its fault
  key, and says what the check saw.
- recover: the next pass that sees the fault gone sends a message that starts with `RECOVERED`,
  names the same fault, and says when it began failing.
- quiet: a pass that finds the same faults as the last pass sends nothing, so stu never hears about
  one fault twice.
- memory: the reported file holds each open fault from run to run, and the fault leaves it once stu
  has its recovery message.
- resend: a send that atc doesn't take stays owed in the reported file, and the next run sends it
  again under the same idempotency key. Can't be driven: no command makes atc refuse or drop a send.

## How a user reaches it

- The systemd timer runs the watcher each minute with the owner's config, and stu reads the messages
  in its own session.

## How to drive it

```wringer
bun verify reported
bun verify action run-watch --port closed
bun verify action run-watch --port closed
bun verify reported
bun verify action run-watch --port open
bun verify inbox
bun verify reported
```

- The first `run-watch` opens the `verify-port` fault, and the second shows the quiet path: its
  `data.stdout` reports no send.
- `reported` shows the fault with nothing owed while it stays open, and without it after the
  recovery. `inbox` shows the two messages from `stu-watch` at its end.

## Gotchas

- `inbox` lists every message since `up`, the earlier passes' messages too. Read the newest ones, at
  the end of `data.messages`.
