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

**stu** is the one conversation I have with my agents. This repo keeps it fed.

The watcher checks my PC and services once a minute, and tells stu when something breaks and again
when it recovers.

## What's inside

- [`apps/watch`](./apps/watch): the watcher.
- [`apps/verify`](./apps/verify): drives the watcher against a throwaway atc daemon.
- [`modules/`](./modules): the domain logic, which does no I/O.
- [`adapters/`](./adapters): one package for each thing the watcher reads or tells, from the host
  and its alerts to atc and the Anthropic quota.
- [`libs/`](./libs): types, schemas and helpers that two or more packages share.

To learn how the watcher works and how to run it, read [docs/](./docs/README.md).
