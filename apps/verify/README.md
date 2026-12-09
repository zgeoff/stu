`bun verify` runs the verify CLI, which starts a throwaway atc daemon, drives the watcher against
it, and records a verdict of what the agent checked in each feature.

To drive each feature and put the report in a pull request, follow the
[`verify` skill](../../.agents/skills/verify/SKILL.md).
