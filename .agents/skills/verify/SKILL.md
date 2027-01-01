---
name: verify
description:
  "Runs stu's watcher against a throwaway atc daemon with `bun verify`, and records a verdict of
  what you checked. Load it before you check a change to the watcher, drive a feature, or put the
  verdicts in a PR."
metadata:
  wringer-template: 'sha256:e167803bf7f2'
  wringer-command: bun verify
---

# Verify stu's watcher

Use `bun verify` to start the app, drive what your change touches the way a user would, and record a
verdict of what you checked. Publish the report to the PR, and hand back its link and each feature
you could not check.

## Key rules

- [Check a change](#check-a-change): drive what your change touches, `done`, then publish.
- [What counts as proof](#what-counts-as-proof): the user's path, with trigger and end state.
- [Drive this app](#drive-this-app): this repo's targets, conventions and baseline.

## References

- [Features](references/features.md): to find the feature your change touches, by area.
- [Edit the skill](references/edit-the-skill.md): before you write or fix a map, or edit this skill
  or the registry.
- [When it goes wrong](references/when-it-goes-wrong.md): when a command fails, a feature misbehaves
  or `done` warns, and what to write in a verdict.
- [Exit codes](references/exit-codes.md): what to do for a failed command's `error.code`.
- [The envelope](references/envelope.md): to read a command's output, or print it in one line.

## Check a change

A feature file is a map, with no steps to run in order. Decide what your change needs checked, and
drive that. Run `bun verify --help` for the commands, and `bun verify <command> --help` for a
command's flags, before you guess one. When anything goes wrong, read
[When it goes wrong](references/when-it-goes-wrong.md).

1. In [Features](references/features.md), find each feature your change touches or your task names,
   and read its map.
2. Start the target your task names, or the first launch target in
   [Drive this app](#drive-this-app). `up` starts a launch target's app from your worktree. `attach`
   connects to an app that runs elsewhere, which never holds your edits. Run `bun verify doctor`.
   Expect: `data.passed: true`.
3. Take one feature at a time. Run `bun verify use --feature <feature>`, then drive each path your
   change can affect with the map's "How to drive it", and open each file in `evidence`.
4. Before the next feature, run
   `bun verify done --checked '<what you did, and what you then saw, in 1,000 characters or fewer>'`.
   Expect: `ok: true`, and no `warnings`.
5. Run `bun verify report --human`. Expect: a tick for each feature. Stop the run with `down`, or
   with `detach` for an attached app, so the run's processes free their memory before the push's git
   hook. Push, open the PR, and run `bun verify publish`. Expect: `ok: true`. Publish again after
   each later commit.

## What counts as proof

Keep these rules in every check. A verdict is your claim that you kept them.

- Drive the path a user takes. Use a query command only to read the state of what you drove, before
  and after it.
- Run `use --feature` before you drive a feature, so its commands count towards its verdict.
- Run `doctor` before you drive: a check of a stale app proves nothing.
- Cover each way in, and the success, cancel, error, empty and reload paths the change can affect.
- Check an effect beyond the page, such as a stored row, a log line or a response.
- Show the trigger and the end state together, in `--checked` and its evidence.
- Count a stub or a fake only where the real outside system would stand, never in place of the app's
  own code, storage or path under test.
- When a path can't be reached, name it in `done` with what blocks it, and drive the closest path
  that can.

## Drive this app

These hold for every feature, so keep them here and out of each map. The help marks each command
`[read]` or `[write]`, and a read-only target refuses each `[write]` command but `publish`.

<!-- repo: conventions -->

- Check a change on `local`, the one target, which is read-write. Run
  `bun verify use --target local`, then `bun verify up`. Here the app under test is the watcher,
  which `up` doesn't start: `up` starts a throwaway atc daemon from the `atc` on your `PATH`, and
  each `run-watch` runs the watcher from your worktree.
- The daemon runs in a new `/tmp/stu-verify-*` folder, the run's folder, with one `claude` session,
  the inbox, which stands in for stu and gets the watcher's messages. While a run is up, `up` reuses
  it and its folder.
- `bun verify action run-watch` runs the watcher once, as the systemd timer does each minute, with
  one `tcp` check, `verify-port`, on the probe port that `up` returns in `data.endpoints.probePort`.
  `--port closed` leaves the port shut, so the check fails. `--port open` listens on the port for
  that pass, so the check passes.
- Each `run-watch` also runs three `alerts-grafana` checks, `verify-grafana-owner`,
  `verify-grafana-agent-backstop` and `verify-grafana-heartbeat`, against a stand-in Grafana. Each
  pass serves it on the same port, the `grafanaPort` that `up` returns beside `probePort`, so the
  Grafana checks' fault keys stay the same from pass to pass, and only what the stand-in holds
  changes. Its fresh `Heartbeat` alert keeps the heartbeat check passing. `--grafana firing` adds an
  owner alert. `--grafana agent-new` adds an agent alert that started a minute before, and
  `--grafana agent-old` adds one that started seven hours before. `--grafana down` answers every
  request with a 503, and `--grafana clear`, the default, serves the `Heartbeat` alert alone.
- The watcher keeps what it told stu in its reported file, in the run's folder, so each pass starts
  from what the passes before it left. Run `bun verify up --restart` for an empty file and an empty
  inbox. Run each verify session in its own worktree, because two sessions in one checkout share the
  run, and one session's passes open and clear faults in the other's inbox.
- Read `bun verify reported` before and after a `run-watch`, to see what the pass changed, such as
  whether the watcher still owes stu a message.
- Declare the target, the action, the commands, the doctor check and the features in the registry,
  [`create-verify-registry.ts`](../../../apps/verify/src/create-verify-registry.ts). CI runs
  `bun verify lint` on each PR, in the `checks` job of `pr.yml`, and the required `pr / checks`
  check reports its result.

<!-- /repo -->

**Reply:** the PR link that `bun verify publish` returned in `data.pr.url`, and each feature you
could not check, with the command that failed and its `error.code`, or what its map says and what
you saw.
