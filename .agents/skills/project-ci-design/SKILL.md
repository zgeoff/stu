---
name: project-ci-design
description:
  'The CI facts of the stu repo and the ci-design rules it replaces. Load it beside ci-design before
  you add, change or review a workflow, a job or .github/ci.yml in stu.'
metadata:
  kind: rule-set
---

# stu CI design

## Facts

| Fact            | Where                                                                            |
| --------------- | -------------------------------------------------------------------------------- |
| Test budget     | none                                                                             |
| Required checks | `gh api repos/zgeoff/stu/rules/branches/main`, the `required_status_checks` rule |

## Departures

- Call `check:test-layout` in [`package.json`](../../../package.json) by its file path, not as
  `chex test-layout`, because `chex ci-plan` treats every chex subcommand in `scripts` as a shared
  check and fails it.
