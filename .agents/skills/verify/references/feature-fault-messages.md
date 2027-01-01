# fault-messages

When a check fails, the watcher sends stu one message to say the fault opened. When the check passes
again, it sends one message to say the fault recovered. A run that sees the same faults as the run
before it sends nothing, unless an earlier send failed and is still owed. The messages reach stu's
atc session from a local program named `stu-watch`.

## Sub-features

- open: a check that fails sends a message that starts with `FAULT`, names the check and its fault
  key, and says what the check saw.
- recover: a pass that no longer sees the fault sends a message that starts with `RECOVERED`, names
  the same fault, and says when it began failing.
- partial and removed: a check that still fails recovers each fault key it no longer sees, and a
  check the owner removes from the config recovers all its faults. Can't be driven: `run-watch`
  writes the same four checks each pass, `verify-port` and three `alerts-grafana` checks. Each has
  at most one fault key at a time, and that key stays the same while it fails: the stand-in Grafana
  serves every pass of a run on one port, so two `--grafana down` passes in a row keep one
  `verify-grafana-heartbeat` fault open.
- quiet: a pass that finds the same faults as the last pass sends nothing, so stu never hears about
  one fault twice.
- memory: the reported file holds each open fault from run to run, and the fault leaves it once stu
  has its recovery message.
- resend: a send that atc doesn't take stays owed in the reported file, and the next run sends it
  again under the same idempotency key. When atc can't run the old key again, the watcher saves a
  new key and sends again in the same run, while it has tries left. Can't be driven: no command
  makes atc refuse or drop a send.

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

- The first `run-watch` opens the `verify-port` fault, and the second shows the quiet path: it sends
  no message.
- `reported` shows the fault with nothing owed while it stays open, and without it after the
  recovery. `inbox` shows the `verify-port` fault's two messages from `stu-watch` at its end.
- These passes leave `--grafana` at `clear`, so a Grafana fault an earlier pass left open recovers
  in the first one. Read only the `verify-port` messages.

## Gotchas

- The reported file keeps what earlier passes left. When a pass left the port closed, the next
  closed pass sends nothing, so run `bun verify up --restart` to drive the open path from the start.
- `inbox` lists every message since `up`, the earlier passes' messages too. Read the newest ones, at
  the end of `data.messages`.
