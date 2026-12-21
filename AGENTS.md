# Working in stu

stu holds what the owner's conversation needs to run, starting with the watcher that reports when
something breaks and when it recovers. Make one change here, for one task. Build what the task
specifies, and keep the docs true: rewrite each sentence that your change makes false. Hand
back an open pull request with green CI and every review finding fixed or answered: watch its
checks after each push, and fix each failure. Don't merge it: Stu, boxxy or the owner merges it.

These mistakes cost the most here:

- code in a package that the [layout](#layout) doesn't allow;
- a behaviour change with no change to the doc that describes the behaviour;
- anything private pushed to this public repo.

## Vision

Aim every design, build and review decision at these goals:

- stu watches over everything you run, handles what it can, and loops you in only when you're needed.
- stu is the glue between your tools, and does the work between them that no script can.
- stu hears when something breaks and when it recovers, and never nags you twice about the same fault.
- Watching something new takes a line of config, or one adapter for a new kind of thing.
- When stu loops you in, the message gives you enough to decide without looking anything up.

## Key rules

- [Before you start](#before-you-start): load the skills your work needs.
- [Layout](#layout): put no I/O in code under `modules/` and `libs/`.
- [Packages](#packages): one exact version per dependency, in the root catalog.
- [Checks](#checks): name the test files you work on, and leave whole-repo runs to CI. Never run the
  type-aware lint locally.
- [Commits and pull requests](#commits-and-pull-requests): Conventional Commits, one PR per change,
  no attribution lines.
- [Public repo](#public-repo): nothing from your machine or anyone's private setup.

## Before you start

- When the task depends on a pull request or an issue, check with `gh` that the pull request has
  merged, or that the issue is closed as completed. Otherwise, stop: open no pull request, and name
  that work in your reply.
- Load the skill for the work before you start it. The skills are in `.agents/skills/`, and
  `.claude/skills` links to that folder:

  | Skill                           | Load before                             |
  | ------------------------------- | --------------------------------------- |
  | `docs-writing`                  | writing or editing any committed prose  |
  | `code-style`                    | writing, reviewing or renaming code     |
  | `testing` and `project-testing` | writing or reviewing a test             |
  | `ci-design` and `project-ci-design` | changing a workflow, a job or a trigger |
  | `skill-writing` and `deslop`    | creating or changing a skill            |
  | `verify`                        | checking a change to the watcher in the running app, and handing back a pull request with that check |

- The repo-sync workflow copies the shared workflows, hooks and scripts from
  [zgeoff/tools](https://github.com/zgeoff/tools), and overwrites local changes. Never edit a
  synced file here. The synced files are those in the shared noslop config, plus those in
  `review.json`. When a synced file is wrong, say so in your PR description.

## Layout

The workspace has four kinds of package. Each package's folder name is its package name, under
`@stu/`, such as `modules/health` for `@stu/health`, and every package sets `"private": true`.

- `apps/` holds the programs that run. In an app, build the adapters and pass them to the modules.
- `modules/` holds the domain logic. In a module, read no files, start no processes, make no
  network calls, and read neither the clock nor the environment. Pass the module the time, the settings and the adapters it calls as arguments. Its tests can then hand it fakes and touch no outside system.
- `adapters/` holds one package for each outside system.
- `libs/` holds types, schemas and pure helpers that two or more packages use. Keep I/O out of a
  lib, the same as a module.

These checks enforce the layout:

- `turbo boundaries` fails on an import that the package's tag doesn't allow. Each package's
  `turbo.json` sets its tag, `app`, `module`, `adapter` or `lib`, and the root `turbo.json` lists
  what each tag may import: a module imports modules and libs, and never an adapter.
- The `zgeoff/import-zones` lint rule fails when a file in `modules/` or `libs/` imports a Node
  module for files, processes or the network, and when a package outside `adapters/` calls `fetch`.
- oxlint's `no-restricted-globals` rule fails on any use of `Date`, `process` or `Bun` in `modules/`
  and `libs/`.

When a check fails, move the code to the kind of package that the layout allows. Never add an
exception to a rule.

## Packages

- Pin every external version once, exactly, in the root `workspaces.catalog`. In each package, write
  `"catalog:"` for an external dependency and `"workspace:*"` for another `@stu/*` package.
- Install with the Bun version in `packageManager`. Another version rewrites unrelated lines of
  `bun.lock`.
- When you add a first-party package, such as one from `@zgeoff/`, add its full name to
  `minimumReleaseAgeExcludes` in `bunfig.toml`. Renovate bumps these packages as soon as they
  publish, and without the entry `bun install` refuses the bump. A scope pattern such as `@zgeoff/*`
  lets nothing through.
- Never ignore an audit finding to get past CI's dependency audit. The one exception
  is an ignore recorded in `audit-ignores.json`, with its reason and expiry.

## Checks

- Rerun the test files you're working on by naming them: `bun run test <file>...`. `bun run test`
  runs `rig unit`, which runs the tests in random order. The pre-push hook runs the related tests of
  the files you push, so don't run `bun run test:related` by hand first. Leave folders and whole
  suites to CI, because on a small host they are slow and can time out tests your change didn't
  break.
- A bare `bun run lint` or `bun run typecheck` refuses outside CI. To check your work before a push,
  lint named files with `bun run lint <file>...`, or run `bun run typecheck` in one package's
  folder.
- When you change a doc, a README or a skill, run `bun run check:docs`, and fix each failure in a file you changed.
- `bun run lint:full` adds the type-aware pass and the type check. Never run it locally, because
  it needs more memory than an agent's host has.
- lefthook runs the light checks before a commit and a push: lint on the files your branch changes,
  the format check, the type check, the tests beside the changed files, and `turbo boundaries`. To
  run the pre-push jobs before you push, and fix each job that fails:

  ```bash
  bun x lefthook run pre-push
  ```

- Leave the larger checks to CI, because the host may have little memory. On every pull request,
  the `checks` job in `pr.yml` runs the shared checks, then the package scripts that
  `.github/ci.yml` lists: `deadcode`, `format:check`, `lint:full`, `typecheck`, `boundaries`,
  `check:test-layout`, `test` and `verify:lint`. Read a failing script's log in that job. The `pr`
  job reports the required `pr / checks` result from it.
- The `Main` workflow runs the same shared checks and scripts on each merge to `main`, each day and
  on dispatch. Commit lint, the local-paths check and the secret scan run only on pull requests.
- `bun verify` runs the watcher against a throwaway atc daemon. Follow the `verify` skill to run it,
  and drive what your change touches, as each feature's map in that skill describes. CI runs
  `bun verify lint`, which checks the maps and the skill against the CLI, through the `verify:lint`
  script in `.github/ci.yml`.

## Commits and pull requests

- Put each change on its own branch, and open a pull request into `main` with the repo's pull
  request template.
- Write commit messages and PR titles as
  [Conventional Commits](https://www.conventionalcommits.org/). Start the subject in lowercase, use
  the imperative ("add X", never "added X"), and keep the whole first line to 72 characters or
  fewer.
- Add no attribution lines: no co-author trailers and no generator notes.

## Public repo

Everything pushed here is public, including commit messages and PR descriptions.

- Leave out home directory paths, host names, addresses, private network names and cloud account
  details.
- Leave out people's names, session IDs, tokens, spend figures and account details.
- Leave issue tracker IDs out of docs, skills and code comments. A PR description may name the
  item it builds.
- In tests and fixtures, use invented values, such as `/tmp/stu-test` for a path.
- Before each commit, search the staged diff:

  ```bash
  git diff --cached | grep -nE 'sk-ant|GOCSPX|AGE-SECRET-KEY|ops_|/home/|\.ts\.net'
  ```

  Remove each match. Search your PR description for the same strings before you open the PR. When a
  match is already in a commit on your branch, rewrite that commit before you push.

**Reply:** the pull request link and its CI state. When the pull request changes a feature's files, add what the `verify` skill's reply asks for: each feature you could not verify. When a pull request or issue the task depends on stopped you, name it instead.
