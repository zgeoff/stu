# The watcher

The watcher tells stu when something of the owner's breaks, and again when it recovers. stu gets one
message when a fault opens and one when it clears, unless the watcher resends a message after atc
has forgotten its key, as [Sending each change once](#sending-each-change-once) says, or sends one
summary in their place, as [After a long silence](#after-a-long-silence) says. A notice, such as an
alert that fired and cleared between two runs, gets one message and no recovery, as
[Notices](#notices) says, with the same exception for a resend. stu gets no message when nothing
changed. The watcher remembers what stu has heard in one JSON file, the reported file, so a restart
repeats no message that the watcher knows stu got. Each message that the systemd service sends
reaches stu through atc as a message from a local program named `stu-watch`.

[The overview](./overview.md) shows where the watcher runs and what it talks to.

## Checks and kinds

A check is one entry in the config: an id, a kind, and the kind's params, such as a host and a port
for `tcp`. Each kind maps its params to the faults it sees now. Each fault has a key that stays the
same from run to run, such as a path or a session id, and one line of text for stu. A kind that
cannot look, such as a `df` that fails, throws. Each kind also throws on a param that its schema
doesn't list, so stu hears of a misspelled param: the check's cannot-run fault names it. Find a
kind's schema near the top of its `make-*-kind.ts` file in `adapters/`.

The engine prefixes each fault key with its check id, so two checks never share a key. A check id
holds no `:`, so the bare id is free for the check's own cannot-run fault: a check that throws or
runs past its timeout opens that fault, and its next good run clears it. A check that throws clears
none of its other faults, because a check that cannot look has not seen them recover. The program
exits when the run ends, which stops a probe still running past its timeout. The service stops a run
that outlives its own time limit, so one hung probe never holds back the next run.

The send window leaves the run time to save what it found when atc hangs. No send starts once the
run is past its send window, and the run cuts a send still running a little after the window closes.
A send that the run skips or cuts stays owed for the next run.

A kind that can look, but can't see one of its faults, marks that key as unseen. The fault stays
open when it is open, and nothing opens when it isn't, so a gap in what a kind sees never reads as a
recovery.

A kind that can't look, while another check tells stu why, runs blind. A blind run keeps every fault
of its check as it is, opens nothing, and opens no cannot-run fault, so one cause reaches stu once.
The blind run names the fault key of its cause. The engine keeps a run blind only while another
check returns that key on the same run, or, while not due, holds it opening or open and is still in
the config. Otherwise the run opens its check's cannot-run fault with the cause, so a cause that no
check reports still reaches stu.

The `alerts-grafana` checks of one run that read the same Grafana with the same token share one read
of its alert list and its rule list, the `heartbeat` check's among them. When either read fails,
each other live check runs blind on the `heartbeat` check's fault for that source, keyed `grafana/`
and a hash of the URL and token. A check that reads another Grafana or uses another token has
another key, so a heartbeat fault from one source never hides a failed read of another. The `missed`
check needs only the rule list, to tell a trusted rule from another, so it runs blind on that fault
only while the rule list fails, and reads the state history while only the alert list fails. A state
history that fails while the rule list reads opens the `missed` check's cannot-run fault.

Each kind gets the time of the run and the time of its check's last run that returned faults. That
second time skips runs that threw or ran blind, so a kind that reads what happened since, such as
the `missed` check, never loses the time a source was down. The reported file holds it under
`lastSeen`. A file from before `lastSeen` gives no check a time, because its `lastRun` counts runs
that threw. The file names its format in `version`, and the watcher reads a file with no version as
the first format.

A check with `everyMin` runs when that many minutes have passed since its last run, less a few
seconds of slack, so a timer that fires a little early still runs it. A last run later than now also
makes the check due, so one run with the clock ahead can't hold the check back. A run that throws
still counts as a run, so a slow kind keeps its interval while it fails.

Each kind gets only the ports it uses, and no kind's package depends on the notifier, so no kind can
send stu a message. No kind gets a process runner or 1Password's environment. The session kinds read
atc through a port that offers only reads. The alert and quota kinds call HTTP through a `fetch`
port that the app passes in, so a test answers their requests without a server.

## Secrets in check params

The watcher reads every `op://` reference in a check's params from 1Password before the check's kind
runs, so a kind gets plain values and never sees a reference. A reference is any string param that
starts with `op://`, at any depth, such as each slot's `token` in `quota-anthropic`. The config
holds no raw token. The watcher reads only the references of the checks that are due.

- The checks of one run share each answer, so a reference that several checks use costs one
  1Password read a run.
- A reference that 1Password can't read stops only its own check. The check opens its cannot-run
  fault with the param's path and the cause, such as
  `the secret at slots.1.token: op read failed (exit 1)`, and never the reference or a value. The
  other checks run.
- A kind can check the params that no secret changes before the watcher reads any reference, so a
  wrong param reaches stu even while a secret can't be read. `alerts-grafana` checks its `watch`
  that way, so a check that still names the removed `agent` watch tells stu to remove it.
- A check reads all its references at once, because one `op read` takes several seconds and the
  check's timeout covers its reads. Each read has its own limit, well inside the check timeout, so a
  hung read fails with a fault that names its param, and the kind keeps time for its own requests.
- The watcher writes a mask that names the param's path, such as `[secret at slots.0.id]`, in place
  of each read value in the faults and in whatever the check throws. A kind that quotes a param,
  such as a slot id, sends no secret to stu, the reported file or the program's output, and two
  masked fault keys stay two faults.

The [`@stu/secrets-op`](../../adapters/secrets-op/README.md) adapter reads each reference with
`op read`, and drops `op`'s stderr. `op` gets only `PATH`, `HOME` and the service account token. The
watcher takes that token from its own `OP_SERVICE_ACCOUNT_TOKEN` environment variable, which the
systemd service loads from an env file, so no file in the config's folder holds a token. A run
without the token reads no reference, and each check that holds one opens its cannot-run fault. Name
the vault and the item in each reference by id, because 1Password counts a lookup by name as three
requests against the service account's limit.

## The alert and quota kinds

The alert and quota kinds read what other systems already watch. Each one throws when it cannot read
its source, so the engine opens the check's cannot-run fault and reports none of the source's faults
as recovered. The engine sends a thrown message to stu, so never put a token, a URL or a response
body in a kind's thrown message.

| Kind              | Reads                                                                        | Fault key                                                                                                                                                                                                             |
| ----------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `alerts-grafana`  | Grafana's alert list and rule list, and for `missed` its alert state history | a live alert's name and Grafana's fingerprint; for `missed`, the rule's name, a hash of the rule and the instance's labels, and the episode's start; `grafana/<source hash>` or `heartbeat` for the `heartbeat` check |
| `alerts-axiom`    | each monitor's recent runs, from Axiom's API                                 | the monitor's id, and `<id>:unseen` when the kind can't see it                                                                                                                                                        |
| `quota-anthropic` | each Claude slot's unified rate-limit headers, from a 1-token request        | the slot's id in the config                                                                                                                                                                                           |

Each `alerts-grafana` check reads one part of what Grafana knows, which its `watch` param names, and
the
[observability design in the cloud repo](https://github.com/zgeoff/cloud/blob/7f64d92c2ac825875e323da73bd075cda013a0fa/docs/design/observability-rework/alerting.md#the-stu-watcher)
sets what each part reports:

- `owner` opens a fault for each firing alert it reads.
- `path` opens a fault for each firing alert it reads, except the `Heartbeat` alert.
- `agent-backstop` opens a fault for an agent alert only once the alert has fired for more than six
  hours.
- `heartbeat` reports what stops every other check reading Grafana, such as a refused token, and a
  `Heartbeat` alert that is missing or stale. It counts only a `Heartbeat` alert whose rule sits in
  one of its `trustedFolders`.

`missed` reads Grafana's annotations, where Grafana's default state history backend keeps each
change of an alert's state, tagged with the alert's labels. It opens a notice for each `owner` or
`alert-path` episode that began inside its window and has cleared, except episodes of the
`Heartbeat` alert and of agent alerts. boxxy files agent alerts as items. The live checks and
`missed` select alerts by the same labels and folders. The window starts before the check's last run
that returned faults, by a margin for Grafana's write lag, so an episode that started and cleared
just before that run still reaches stu. An episode that began before the window is left out, because
an earlier run of the live checks or of `missed` had the chance to report it.

Grafana answers with the newest changes, up to a limit, so a busy rule can push another rule's
episode out of the read. When the read reaches the limit, `missed` reads each rule in a trusted
folder on its own, whatever its labels, and a notice tells stu that episodes from other folders may
be missing.

An episode that began inside that margin can reach stu from the live checks and once more from
`missed`. Each episode's key holds its start, so `missed` sends it once, apart from a resend after
atc forgets the key, as [Sending each change once](#sending-each-change-once) says.

An alert that its rule keeps firing, which Grafana marks `Recovering`, has not cleared. When that
run lies further back than the check reads, a notice tells stu which span it didn't read.

An alert reaches stu with its rule's text only when Grafana's rule list places its rule in a folder
whose UID is one of the check's `trustedFolders`. The watcher finds the rule by the UID that Grafana
puts on each alert and each history change, and the rule list names the rule's folder by UID. A
title proves nothing, because anyone who can make a folder can give it a trusted folder's title.
Only someone who can edit a folder can put a rule in it, so an alert from another folder reaches stu
with none of its rule's name, folder or text, and its fault key holds Grafana's fingerprint, or for
`missed` the episode's hash, in place of the name. The checks still select alerts by folder title,
and a title that two folders share selects neither folder's rules. The `heartbeat` check reports a
title that another folder shares with a folder it trusts, because the shared title hides the
`Heartbeat` and every `alert-path` alert.

A trusted alert's guidance, such as its first step, is the rule's annotation as its author wrote it,
from the rule list, because a value Grafana fills in comes from what the rule measures. The summary
that Grafana rendered and each label value reach stu quoted, so none can read as the line's own
text.

`alerts-axiom` counts a monitor as firing while its newest run left it `open`, and one open group is
enough for a monitor that groups its results. The kind reads runs because Axiom's notifications
leave out a change that no notifier was told of, so a monitor with no notifier would always look
healthy. When a monitor's newest run failed, or it has no run within a few of its intervals, the
kind marks its fault as unseen and opens a second fault that says so. The kind reads only enabled
`Threshold` and `AnomalyDetection` monitors, because a disabled monitor stops running and the other
types never resolve. A monitor type the kind doesn't know makes it throw.

`alerts-axiom` reads the monitor list, then at most 4 histories at a time, so a run sends Axiom a
small burst however many monitors it has. Each request has its own time limit, and the whole kind
has a deadline. Both end the kind before the watcher's check timeout, so a request that hangs fails
with a message that names what it read: the monitor list or one monitor's history. When one history
read fails, the kind throws and starts no other history read.

`quota-anthropic` reads every slot's use at once, because the check has a time limit. A slot is over
its limit when its `7d` use is at or above `sevenPct`, and each slot over its line gives one fault.
The kind reads no `5h` use, because the subscription has no `5h` window. The request asks for
`claude-haiku-4-5`, because the subscription route answers `claude-haiku-5-5` with a 429 that has no
use headers. An answer, a 429 included, counts as a reading when it carries the `7d` use header.
When any slot cannot be read, the whole check throws, so the check opens one fault and never a
recovery for a slot it could not read.

## What a fault owes stu

```mermaid
stateDiagram-v2
  [*] --> opening: check sees a new fault
  opening --> open: atc takes the open
  opening --> opening: atc will never run the send key, so the fault takes the next one
  open --> clearing: check runs without it, or the check leaves the config
  clearing --> clearing: atc will never run the send key, so the fault takes the next one
  clearing --> [*]: atc takes the recovery
```

Each fault in the reported file is opening, open or clearing. An opening fault owes stu its open
message, an open fault owes nothing, and a clearing fault owes stu its recovery. A send that atc
takes moves the fault on, and a send that fails leaves the fault owing it, so the next run sends it
again.

Outside a long silence, a run first resends what earlier runs still owe, with all the opens ahead of
any recovery, then decides what changed. A fault that still owes a send after that resend is left as
it is. So a fault whose open stu may not have yet keeps owing the open, even when it clears: the
open may have reached stu with its reply lost, and a recovery for an open stu never got would
confuse it. Once atc takes the open, the recovery follows. A fault that comes back after its
recovery was sent opens again, with a new open time.

## Notices

A kind marks a fault as a notice when it reports something that happened, such as an alert that
fired and cleared, and has nothing to recover from. The notices that one check opens in one run
share one send key, so stu gets one `NOTICE` message that lists them. A run that opens more notices
than one message holds splits them into batches, each under its own send key, because atc refuses a
request past a fixed size. The engine cuts each line a kind returns to a fixed length, and a batch
holds a fixed number of lines and characters, so a batch of notices stays under that size. A fault's
message and a summary also hold fault keys, which the engine doesn't cut, so a very long key can
still make a message that atc refuses. A notice stays in the reported file, silent, while its check
keeps returning it, and leaves with no message once the check stops. A notice whose message atc
hasn't taken stays owed, even after its check stops returning it.

## After a long silence

When stu may have missed messages for an hour or more, a run sends one summary in place of every
message owed. The summary lists each open fault once, and its last part says that every fault it
doesn't list had cleared. A fault that came and went before a part listed it gets no message of its
own.

The summary goes out one part at a time, each the size of a notice batch. The run saves the text and
the key of the part being sent in the reported file before the part's first try. A part whose reply
was lost may have reached stu, so the next run resends it unchanged, even when its faults have
changed since, and atc drops the repeat. The file also holds the keys of the faults in the parts atc
took. The next part lists only faults that no part listed before, so stu never hears of one twice,
and faults that keep changing never hold back a fault that stu hasn't heard of.

A listed fault that clears owes its recovery, which goes out once atc has taken the whole summary.
Sent any earlier, it could reach stu before the part that says the fault is broken. The summary
leaves out notices, which stay owed, and the run sends them ahead of the summary, so a summary of
many parts never uses up the run's sends before them.

A silence starts at the first send that fails. A silence that owes no summary ends when atc takes a
message. A silence that owes one ends when atc takes the summary's last part and no fault is left to
list. When a silence ends with other messages still owed, a new one starts at that time. The
reported file holds the silence's start and the summary's send key, so the summary stays owed until
atc takes it, even when every fault has cleared. A check that last ran an hour ago or more and is a
few minutes late starts a silence too. That silence sends its summary only when a fault opened or
cleared since.

Every send key a fault owes is in the file before its first try, and the run saves the file again
after each send that atc takes. A run killed between a send and its save leaves the send owed, and
the next run's resend settles it, as [Sending each change once](#sending-each-change-once)
describes.

## The watcher's own files

A run makes the reported file's folder, then holds a lock on a file beside the reported file while
it checks the `notify` block, reads, sends and saves. A run that finds the lock held checks nothing,
sends nothing and saves nothing, so two runs never send the same change or overwrite each other's
saves.

A run needs its config to know whom to tell, and its reported file to know what it has told. Each
file has a check of its own, under an id that starts with `stu-watch.`, which no config can hold.

Each config that loads leaves a copy of its `notify` block and `statePath` beside it, in a file that
ends in `.last-good`, and a copy that can't be saved is a fault too. When the config doesn't load,
or its `notify` block fits no notifier, the run reaches stu through that copy, sends what it still
owes, and opens one fault. It runs none of the config's checks, and clears no other check's fault,
because it can't know which checks the config still holds. The copy leaves out the checks, because a
check's params can hold a token. The message leaves out the JSON parser's own text and each unknown
key, because either one can quote a token.

When the `notify` block changes, the run first sends a message through the new one, which says that
the config now names it. The copy keeps the old address until atc takes that message. While atc
refuses it, such as for a mistyped `session`, the run sends through the old address, opens one fault
that says so, and runs the checks as usual.

When the reported file holds damaged text, the run keeps a copy of it whose name ends in `.damaged`
when it can, and starts again from an empty one. stu then hears again about each fault that is still
open, and never hears of a recovery that came before that run, so the message says both.

When the reported file can't be read for another reason, such as its permissions, the run changes
nothing and runs no check, because the file may be whole. When the file can't be saved, such as on a
full disk, no send key can be stored, and a new fault would reach stu again on every run, so the run
sends no new fault. In both cases the run sends stu one message, under a key that stays the same
while the failure lasts, so atc runs the message once while it remembers the key. The key of a
failed save changes with each state saved, so a later full disk reaches stu again. The key of a
failed read can't, so a second one soon after the first stays silent. No recovery follows, because
the watcher has nowhere to remember that it sent the message.

## Sending each change once

Every owed send carries an idempotency key, made from the fault key, the kind of send and the time
the fault opened. The key for a part of a summary is made instead from the time of the run that
first owed the summary and the part's text. The engine stores the key in the reported file before
the first try. atc runs a key once and answers a repeat with the first send's message, so a resend
of a message that reached stu adds nothing.

atc refuses to run a key again in these cases:

- atc answers `outcome_unknown` when it cannot tell whether the first send ran. The notifier asks
  atc for the message whose id the error holds. When atc holds it, the send counts as taken. When
  atc answers that it holds no such message, or the error holds no id, the watcher needs a new key.
- atc answers `idempotency_conflict` when a resend differs from the first send, such as after the
  owner changes the session in the config's `notify` block. The watcher needs a new key.

For a send that needs a new key, the engine adds a counter to the old key and saves the file before
it sends again. A lost reply to that send then replays on the next run, and stu still gets one
message.

atc keeps a used key for a fixed retention, which its hello answer gives. A resend after that
retention, such as after the PC slept, reaches stu twice.

## How the notifier reaches atc

The config's `notify` block picks the notifier by its `kind`, from the
[notifier table](../../apps/watch/src/tables/build-notifiers.ts) in the watch app, as each check
picks its kind. `atc` is the one notifier kind, and its `session` param is the atc id of stu's
session.

The notifier calls atc through `connect()` from `@atcx/client`, the package that atc's own terminal
client and CLI use. Each call opens one connection, says hello, makes the one call and closes the
connection. `connect()` finds the daemon's client socket, `atc-daemon.sock`. atc also opens
`atc.sock` in the same folder. Session hooks report on `atc.sock`, and it answers no client call.
The daemon puts both sockets in `$XDG_RUNTIME_DIR` as its own environment sets it, or in
`~/.local/state/atc` when that variable is unset. A systemd user unit can get a different
`$XDG_RUNTIME_DIR` from the daemon's. So `connect()` first tries `atc-daemon.sock` under the
watcher's own `$XDG_RUNTIME_DIR`, then the socket path that the daemon records in
`~/.local/state/atc/daemon.json`. It never starts a daemon.

The notifier sends to the atc id of the session in the config, as `session.message` takes it, and
looks no session up by name.

The connect, the hello and the call share one timeout. A daemon that answers nothing in time, one
that is not there and a connection that drops all count as unreached, and the owed message waits for
the next run. A refusal from the daemon, such as `no_such_session`, counts as a failed send that
keeps the message owed with the refusal's code.

## How atc labels the sender

atc labels a message by who sent it. A program outside every atc session, whose hello gives a client
name that does not start with `atc/`, sends as `local`, and atc labels its message with the `from`
it gives. The notifier connects with the client name `stu-watch/<version>` and sends with
`from: "stu-watch"`. A run started from a session's shell reaches stu as that session, because atc
identifies the caller from the kernel first. The systemd user service runs outside every session.

`connect()` sends the contract's major version in its hello, and a daemon on another major version
refuses the hello with `protocol_mismatch`. A daemon can instead close the connection before it
reads a hello that an older client's wire format makes undecodable, which the notifier reads as
`the connection closed`. Either way the send fails, and the owed message waits in the reported file
until the watcher moves to the daemon's version. A change to the message request shows as a type
error when the pinned `@atcx/client` and `@atcx/contract` versions rise.

## Limits

- Nothing watches the watcher. A stopped timer is silent.
- A config that has never loaded has no copy to reach stu through, so only the service's journal
  shows its mistake. A `session` that atc doesn't know shows there only once a message is due.
- A probe from this PC fails when the PC's own network is down, so the tcp and http kinds then
  report faults that are this PC's.
