# Features

## Faults

- [fault-messages](feature-fault-messages.md): stu hears once when a fault opens and once when it
  clears, through atc

## Checks

- [check-kinds](feature-check-kinds.md): Each check in the config looks at one thing, on its own
  interval, and names what it finds
- [secret-params](feature-secret-params.md): A check's op:// params reach its kind as values from
  1Password, masked in every message (can't be driven: run-watch writes no op:// param)
