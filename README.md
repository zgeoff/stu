<div align="center">
  <h1>stu</h1>

  <p>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
  </p>

  <p>
    <a href="./docs/README.md">Documentation</a> •
    <a href="./docs/guides/run-the-watcher.md">Run the watcher</a>
  </p>
</div>

stu holds what the owner's conversation with their agents needs to run.

The repo holds one program: the watcher. It checks the owner's PC and services once a minute, and
sends stu a message when a fault opens and another when the fault recovers.

## Quick start

Install the dependencies with the Bun version in the `packageManager` field of
[package.json](./package.json):

```bash
bun install
```

## Checks

If you change this repo, run these before you push:

```bash
bun run typecheck
bun run lint
bun run test
bun run check:docs
```

CI runs the shared checks and the package scripts that [.github/ci.yml](./.github/ci.yml) lists, so
read that file for the exact list. It also scans each pull request for secrets, and checks its title
and description.

## Layout

- `apps/`: the watcher, the one program that runs.
- `modules/`: the domain logic, which does no I/O.
- `adapters/`: one package for each outside system.
- `libs/`: types, schemas and pure helpers that two or more packages share.
- `docs/`: the architecture docs and the guides.
- `scripts/`: the scripts that the package scripts run.

## Documentation

To learn how the watcher works and how to run it, read [docs/](./docs/README.md).
