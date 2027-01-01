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
- alerts-grafana: an `owner` check opens one fault for each firing alert it reads, keyed by the
  alert name and fingerprint. While Grafana can't be read, the `heartbeat` check opens a fault keyed
  `grafana/` and a hash of Grafana's URL and token, and the `owner` check runs blind and keeps its
  faults. The `tcp` check still runs. The `agent-backstop` check opens a fault only once an agent
  alert has fired for more than six hours, and sends stu nothing when one starts. The `path` check
  reports each alert in the `alert-path` folder except the `Heartbeat` alert. `run-watch` drives the
  `owner`, `agent-backstop` and `heartbeat` checks. Can't be driven: the `path` check, because
  `run-watch` writes none.
- notices: the `missed` watch opens notices, each sent once and never recovered. Each check's
  notices of a run go out in one or more messages, with at most 50 notices in a message. Can't be
  driven: `run-watch` writes no `missed` check, and its stand-in Grafana holds no alert state
  history.
- the other kinds: `memory`, `disk`, `http`, `session-dead`, `session-stuck`, `alerts-axiom` and
  `quota-anthropic`. Can't be driven: `run-watch` writes only a `tcp` check and three
  `alerts-grafana` checks.

## How a user reaches it

- The owner adds a check to the watcher's config, and the next run of the systemd timer runs it. For
  the checks the owner runs, see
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
  For `alerts-grafana`:

```wringer
bun verify action run-watch --port open --grafana firing
bun verify action run-watch --port open --grafana down
bun verify reported
bun verify action run-watch --port open --grafana clear
bun verify inbox
```

- The firing pass opens `verify-grafana-owner`'s fault. The down pass opens
  `verify-grafana-heartbeat:grafana/<hash>`, and `reported` still holds the owner fault, with the
  owner check's last good read under `lastSeen`. The clear pass recovers both, and `inbox` shows a
  `FAULT` and a `RECOVERED` message for each. With `--port closed`, the first pass also opens
  `verify-port`'s fault, because the `tcp` check runs whatever Grafana answers. The fault stays open
  while the port stays closed, so later closed passes send no new `FAULT` for it.
- For the `agent-backstop` check, run the passes below after the owner passes above:

```wringer
bun verify action run-watch --port open --grafana agent-new
bun verify inbox
bun verify action run-watch --port open --grafana agent-old
bun verify inbox
bun verify action run-watch --port open --grafana clear
bun verify inbox
```

- The `agent-new` pass serves an agent alert that started a minute before, and `inbox` shows no new
  message. The `agent-old` pass serves the same alert, started seven hours before, and `inbox` shows
  a `FAULT verify-grafana-agent-backstop:` message that says the alert has fired for over 6 hours.
  After the clear pass, `inbox` shows its `RECOVERED` message.
- For a change to another kind, drive the `tcp` check to show the engine still opens and clears its
  faults, and name the kind in `--not-reached`.

## Gotchas

- A `tcp` check with the port closed fails with a fault, and never with a cannot-run fault, because
  the probe ran and saw no answer.
