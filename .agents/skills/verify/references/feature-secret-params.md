# secret-params

A check's param that starts with `op://` names a secret in 1Password. The watcher reads it before
the check's kind runs, so the kind gets the value and never the reference. Each message, fault and
error shows a mask, such as `[secret at slots.0.token]`, in place of a value it read.

## Sub-features

- read: the watcher reads each `op://` param of a due check, at any depth, with `op read`. Checks
  that share a reference share one read in a run. Can't be driven: `run-watch` writes no `op://`
  param, and a run has no 1Password service account.
- unreadable: a reference that 1Password can't read opens the check's cannot-run fault, which names
  the param's path and never the reference. The other checks still run. Can't be driven: `run-watch`
  writes no `op://` param.
- mask: a kind that quotes a param it got from 1Password, such as a slot id, sends the mask in its
  place. Can't be driven: `run-watch` writes no `op://` param.

## How a user reaches it

- The owner writes an `op://` reference in a check's params, such as each slot's `token` in
  `quota-anthropic`. The systemd service gives the watcher the service account token.

## How to drive it

No command drives this feature. For a change to it, run `bun verify use --feature secret-params`.
Then, with that feature still current, drive the `tcp` check as
[check-kinds](feature-check-kinds.md) says. The `tcp` check has no `op://` param, so the drive shows
that the watcher still runs a check with none. Name each sub-feature above in `--not-reached`.

## Gotchas

- `run-watch` writes a config with no `op://` param, so the watcher never starts `op`.
