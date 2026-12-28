# Run the watcher

Set up the watcher on your PC: write its config, give it a 1Password token, install its systemd user
units, and check one run. The watcher then runs once a minute and sends stu a message about each
fault it finds. You need Bun at `~/.bun/bin/bun`, a running atc daemon, the atc id of stu's session,
`op`, and a 1Password service account that can read the vaults that hold the tokens.

## Write the config

1. Copy the example config to the name git ignores:

   ```bash
   cp apps/watch/stu-watch.config.example.json apps/watch/stu-watch.config.json
   ```

2. Set `notify.session` to the atc id of stu's session. Find `notify`, `statePath` and the other
   top-level keys in the [config schema](../../libs/model/src/watch-config-schema.ts).
3. Edit `checks`. Give each check a kind and its params. The kinds are `memory`, `disk`, `tcp`,
   `http`, `session-dead`, `session-stuck`, `alerts-grafana`, `alerts-axiom` and `quota-anthropic`.
   `session-dead` takes no params. Find the params of each other kind in the schema near the top of
   its `make-*-kind.ts` file in `adapters/`.
4. For a `disk` that can go missing, such as an external drive, write its mount point in `paths`, as
   `df` prints it, and set `mustBeMounted` to `true`. Give it a check of its own, because a check
   that finds one disk missing reads none of its other disks.
5. For Grafana, add one `alerts-grafana` check for each `watch`: `path`, `owner`, `agent-backstop`,
   `agent`, `heartbeat` and `missed`. Set `grafanaURL` to Grafana's tailnet URL, and `token` to the
   `op://` reference of the watcher's own Grafana Viewer token. Set `trustedFolders` on each check
   to the UIDs of the Grafana folders that cloud provisions, and on `heartbeat` to the UID of the
   `alert-path` folder only. Find a folder's UID in its Grafana URL, after `/dashboards/f/`. An
   alert from another folder reaches stu without its rule's name or text. Leave out `everyMin`, so
   each runs every minute.
6. For the atc gateway's public route, add an `http` check with the route's public URL and
   `status: 200`, as the example's `public-gateway` check does.
7. For `alerts-axiom`, set the `op://` reference of an Axiom token that can read the monitors and
   their datasets.
8. For `quota-anthropic`, set the `op://` reference of each slot's token.

Write each token as an `op://<vault_id>/<item_id>/<field>` reference, with the vault and item ids,
because 1Password counts a lookup by name as three requests. The watcher reads each reference before
the check runs. Any string param can be a reference.

The watcher reads a relative `statePath` from the config file's folder. git ignores
`stu-watch.config.json` and `stu-watch.reported.json` wherever they are, because they hold private
names.

## Give the watcher the service account token

The watcher reads the references with `op`, which needs a 1Password service account token. The
service loads the token from `~/.config/stu-watch/env`.

1. Create the env file, readable only by you:

   ```bash
   mkdir -p ~/.config/stu-watch && install -m 600 /dev/null ~/.config/stu-watch/env
   ```

2. Open `~/.config/stu-watch/env` in an editor, and add this line, with the token in place of
   `<service_account_token>`:

   ```text
   OP_SERVICE_ACCOUNT_TOKEN=<service_account_token>
   ```

Without the file, the service still runs, and each check that holds a reference opens its cannot-run
fault.

## Move a config from before the notify block

A config with a top-level `atc` block fails to load, and a check with `opServiceAccountToken` or
`tokenRef` opens its cannot-run fault. To move such a config:

1. Replace `"atc": { "session": "<session_id>" }` with
   `"notify": { "kind": "atc", "session": "<session_id>" }`.
2. Move the value of `opServiceAccountToken` in the `quota-anthropic` check to the env file, as
   [Give the watcher the service account token](#give-the-watcher-the-service-account-token) says.
   Then delete `opServiceAccountToken` from the check.
3. Rename each slot's `tokenRef` to `token`, and keep its `op://` reference.
4. Store each raw `token` of `alerts-axiom` in 1Password, and replace it with the `op://` reference
   of the stored item, with the vault and item ids.
5. When the config holds an `alerts-prometheus` check, follow
   [Move from the alerts-prometheus checks](#move-from-the-alerts-prometheus-checks) now, and stop
   here: its last step starts the run. Each such check opens its cannot-run fault until you move it.
6. Start one run, as step 2 of [Install the timer](#install-the-timer) says.

   Expect: `ExecMainStatus=0`, and stu gets no new message.

## Move from the alerts-prometheus checks

The watcher has no `alerts-prometheus` kind, so each check of that kind opens its cannot-run fault.
Move to Grafana only once Grafana holds the alert rules. Before that, the Grafana checks read no
alert, and stu hears of no production fault.

1. Check that the cloud repo's Grafana alert rule groups are deployed, the `Heartbeat` rule among
   them.

   Expect: Grafana's alert rules page lists each group.

2. Read the watcher's Viewer token with the watcher's 1Password service account, from its env file,
   with the token's reference in place of `<token_reference>`. The env file loads only inside the
   command substitution, so the service account token stays out of your shell and out of any
   command's arguments:

   ```bash
   grafana_token="$(set -a; . ~/.config/stu-watch/env; set +a; op read '<token_reference>')" && echo 'token read'
   ```

   Expect: `token read`. When `op` fails, fix the env file or the reference before you go on, as
   [Give the watcher the service account token](#give-the-watcher-the-service-account-token) says.

3. Read the UID of the `Heartbeat` rule in the `alert-path` folder from Grafana's rule list, with
   `jq`. Put Grafana's tailnet URL in place of `<grafana_url>`, and the folder's UID in place of
   `<alert_path_folder_uid>`:

   ```bash
   heartbeat_uid="$(curl -s -H "Authorization: Bearer $grafana_token" '<grafana_url>/api/prometheus/grafana/api/v1/rules?limit_alerts=0' | jq -r '.data.groups[] | select(.folderUid == "<alert_path_folder_uid>") | .rules[] | select(.name == "Heartbeat") | .uid')" && echo "$heartbeat_uid"
   ```

   Expect: one UID. When the command prints nothing, the rule is missing from that folder, and the
   `heartbeat` check reports it missing.

4. Check that the title `alert-path`, which the watcher selects alerts by, belongs to that folder
   alone:

   ```bash
   curl -s -H "Authorization: Bearer $grafana_token" '<grafana_url>/api/prometheus/grafana/api/v1/rules?limit_alerts=0' | jq -r '[.data.groups[] | select(.file == "alert-path") | .folderUid] | unique | .[]'
   ```

   Expect: one line, the same `<alert_path_folder_uid>` as in step 3. Any other UID is a folder that
   took the title, which hides the `Heartbeat` from every check. Rename or remove that folder. When
   your folder's UID is missing, give the folder the title `alert-path` again.

5. Read the `Heartbeat` alert as the watcher reads it: firing, not silenced, not inhibited, and from
   that rule:

   ```bash
   curl -s -G -H "Authorization: Bearer $grafana_token" --data-urlencode 'active=true' --data-urlencode 'silenced=false' --data-urlencode 'inhibited=false' --data-urlencode "filter=__alert_rule_uid__=\"$heartbeat_uid\"" '<grafana_url>/api/alertmanager/grafana/api/v2/alerts'
   ```

   Expect: one alert, whose `scrapedAt` annotation is a few minutes old at most.

6. Replace each `alerts-prometheus` check with the six `alerts-grafana` checks, as step 5 of
   [Write the config](#write-the-config) says.
7. Start one run, as step 2 of [Install the timer](#install-the-timer) says.

   Expect: `ExecMainStatus=0`.

## Install the timer

The service file runs the watcher from `~/stu`. When your clone is elsewhere, set `WorkingDirectory`
in a drop-in with `systemctl --user edit stu-watch.service` after step 1. The watcher runs `op` from
the service's `PATH`. When `op` is in another folder, set `Environment=PATH=` in the same drop-in.

1. Link the units from the repo root:

   ```bash
   systemctl --user link "$PWD/apps/watch/systemd/stu-watch.service" "$PWD/apps/watch/systemd/stu-watch.timer"
   ```

2. Start one run:

   ```bash
   systemctl --user start stu-watch.service
   ```

3. Check the run's exit code:

   ```bash
   systemctl --user show -p ExecMainStatus stu-watch.service
   ```

   Expect: `ExecMainStatus=0`. A `1` means the run failed, either on a send that the next run tries
   again or on a config or state file the run cannot read or save. Once a config has loaded, stu
   also gets a message about a later mistake in it. Run `journalctl --user -u stu-watch.service` to
   see the reason the run printed, such as
   `atc send failed: no atc daemon answers at <socket path>`. For that error, start the atc daemon
   and repeat step 2.

4. Start the timer:

   ```bash
   systemctl --user enable --now stu-watch.timer
   ```

To try a fault, add a `tcp` check aimed at a port where nothing listens, and start one run. stu gets
one `FAULT` message from `stu-watch`, and a second run sends nothing.
