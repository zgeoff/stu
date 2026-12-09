# check-kinds

Each entry in the watcher's config is a check: an id, a kind such as `tcp`, `http`, `disk` or
`session-dead`, and that kind's params. A check's kind turns what it sees into faults, each with a
key that stays the same from run to run. The watcher runs each check when it's due.

## Sub-features

- tcp: a `tcp` check fails while nothing answers on its host and port, with a fault keyed by the
  check id, the host and the port.
- interval: a check with `everyMin` runs once that many minutes have passed since its last run, less
  a few seconds of slack for a timer that fires early. Can't be driven: `run-watch` writes a config
  with no `everyMin`.
- cannot-run: a check that throws, runs past its timeout or names a kind the watcher doesn't have
  opens a fault under its bare check id, and keeps its other faults open until a good run. Can't be
  driven: the `tcp` check that `run-watch` writes never throws.
- the other kinds: `memory`, `disk`, `http`, `session-dead`, `session-stuck`, `alerts-prometheus`,
  `alerts-axiom` and `quota-anthropic`. Can't be driven: `run-watch` writes only a `tcp` check.

## How a user reaches it

- The owner adds a check to the watcher's config, and the next run of the systemd timer runs it. For
  one check of each kind, see
  [`stu-watch.config.example.json`](../../../../apps/watch/stu-watch.config.example.json).

## How to drive it

```wringer
bun verify action run-watch --port closed
bun verify reported
bun verify action run-watch --port open
bun verify reported
```

- `reported` shows the `tcp` check's fault, keyed by the check id, the host and the `probePort` that
  `up` returned, after the closed pass, and the check's last run under `lastRun` after each pass.
- For a change to another kind, drive the `tcp` check to show the engine still opens and clears its
  faults, and name the kind in `--not-reached`.

## Gotchas

- A `tcp` check with the port closed fails with a fault, and never with a cannot-run fault, because
  the probe ran and saw no answer.
