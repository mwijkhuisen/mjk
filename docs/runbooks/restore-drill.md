# Runbook: restore drill

For the owner. Monthly (and once for P1e's criterion 9): restore the latest snapshot into a throw-away database, compare row counts with production, check a sample of originals by sha256, and see that the excluded tables come back empty. It also measures the RTO (A§17.6). The code wins where this text differs.

Safety: the drill cannot touch production. It runs with the workstation key (§1), restores into a directory and into a throw-away PostgreSQL container on its own Docker network that has no host port and is not named `mjk-*`, `rws` or `f1`. Only the two read-only count queries touch production (§4). Do not run the drill on the VM if disk is tight: the restore needs the size of the dump plus the originals.

Shorthand for the VM (production counts only):

```bash
mjkc() { docker compose -p mjk -f /etc/mjk/compose.yaml --env-file /srv/mjk/state/current.env "$@"; }
```

Start a stopwatch: the RTO is the time from §1 to the end of §5, plus the reinstall time of `docs/runbooks/install.md` (A§17.6 estimates about a day, [U]).

## 1. Restore the files

On the workstation, with the environment of `docs/runbooks/backup.md` §4 (`RESTIC_REPOSITORY`, `RESTIC_PASSWORD_FILE`, `AWS_SHARED_CREDENTIALS_FILE`, `AWS_DEFAULT_REGION`, and `RESTIC_KEY_HINT`, the real key's full id from the password manager: restic tries it first, so key files planted under `keys/` should not stop the restore, A§17.6 [U]):

```bash
D=$(mktemp -d /var/tmp/mjk-drill.XXXXXX); echo "$D"
restic snapshots --host mjk --tag nightly
restic restore latest --host mjk --tag nightly --target "$D"
ls -l "$D/srv/mjk/backup-staging/mjk.dump"; du -sh "$D/srv/mjk/originals" 2>/dev/null || echo 'no originals yet (P3b)'
```

`restic restore` verifies what it writes. To pick a snapshot other than the latest, give its id instead of `latest`.

## 2. A throw-away database

```bash
docker network create drill-net
PW=$(openssl rand -hex 16)
docker run -d --name drill-pg --network drill-net --tmpfs /var/lib/postgresql \
  -e POSTGRES_PASSWORD="$PW" \
  -e POSTGRES_INITDB_ARGS='--locale-provider=builtin --builtin-locale=C.UTF-8' \
  postgres:18.6-trixie@sha256:e3d24f6906d0760bf4da0dae872415391ededefad23fd471c47dc53b0ddf3c42
until docker exec drill-pg pg_isready -h 127.0.0.1 -U postgres; do sleep 1; done
docker exec drill-pg createdb -U postgres drill
docker cp "$D/srv/mjk/backup-staging/mjk.dump" drill-pg:/tmp/mjk.dump
docker exec drill-pg pg_restore -U postgres -d drill --no-owner --no-privileges --exit-on-error /tmp/mjk.dump
```

`--no-owner --no-privileges` because the five logins do not exist in the drill cluster; owners and grants are not part of what the drill proves. The dump is custom format: the `pg_restore` of the same major version (18) reads it. The extensions (`pg_trgm`, `unaccent`, `citext`) are created by the restore.

## 3. Row counts of the drill

```bash
docker exec -i drill-pg psql -X -At -U postgres -d drill <<'SQL' > /tmp/counts-drill.txt
SELECT format('SELECT %L, count(*) FROM public.%I', c.relname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') ORDER BY c.relname \gexec
SQL
wc -l /tmp/counts-drill.txt
```

## 4. Row counts of production, and the comparison (criterion 9)

On the VM (a read-only query as the superuser inside the `db` container; it prints counts, never rows):

```bash
mjkc exec -T db psql -X -At -U postgres -d mjk <<'SQL' > /tmp/counts-prod.txt
SELECT format('SELECT %L, count(*) FROM public.%I', c.relname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') ORDER BY c.relname \gexec
SQL
```

Copy `/tmp/counts-prod.txt` to the workstation (it holds table names and numbers only) and compare:

```bash
diff /tmp/counts-prod.txt /tmp/counts-drill.txt
```

Expected, in this order of importance:
1. Every table except the five below has the same count in both files. A table that gained rows after the snapshot (the nightly run is at 01:43; run the drill the next morning, and expect small differences in tables that change during the day, such as `museum_change` or `job`) is fine only if you can explain it; a table that is smaller than in production by a lot is a failed drill.
2. The tables whose data A§17.6 excludes come back **empty**: `job` now, and `session`, `email_code`, `auth_challenge` and `rate_limit` once P2a adds them. Their lines in `counts-drill.txt` read `<table>|0`, while production has rows. Confirm:

```bash
grep -E '^(job|session|email_code|auth_challenge|rate_limit)\|' /tmp/counts-drill.txt
```

The next drill is the first with the P2a and P2b tables: `app_user`, `invite`, `passkey`, `audit_log` and `content_ip_log` come back with production's counts, and `session`, `email_code`, `auth_challenge`, `rate_limit` and `job` (the dump's `--exclude-table-data` list, `apps/server/src/backup/plan.ts`) come back empty. Write both into A§17.6.

3. The structure is intact: the same tables exist in both files (the `diff` above shows a missing or extra table as a whole line).

An optional structure comparison. `pg_dump` 17.6+ and 18 write a random `\restrict` line, so strip it before comparing (CLAUDE.md gotcha):

```bash
docker exec drill-pg pg_dump -U postgres -d drill --schema-only | grep -v -E '^\\(un)?restrict ' > /tmp/schema-drill.sql
```

and the same from production (`mjkc exec -T db pg_dump -U postgres -d mjk --schema-only | grep -v -E '^\\(un)?restrict '`); the two differ only in ownership lines, which `--no-owner` dropped.

## 5. The originals

Empty until P3b adds uploads; when there are some, check a sample by sha256. On the VM, hash 20 random originals and compare with the restored files (the file names are the same under `/srv/mjk/originals`):

```bash
# on the VM
( cd /srv/mjk/originals && find . -type f | shuf -n 20 | xargs -r sha256sum ) > /root/originals-sample.sha256
# copy it to the workstation, then there:
( cd "$D/srv/mjk/originals" && sha256sum --check --quiet /path/to/originals-sample.sha256 ) && echo 'originals match'
```

A file uploaded after the snapshot is missing from the restore; that is not a failure, a mismatching hash is.

## 6. Deletions since the snapshot

A restore brings back members who deleted their account after the snapshot, so a restore is not finished until those deletions are applied again (A§13.5, A§17.6, P3d). The drill proves the list is complete and parses; the replay itself is proven in CI (`apps/server/test/lifecycle/restore-replay.int.test.ts`).

**The ids file.** One line per account, `<account id>` or `<account id> all|keep` (the member's choice; a line without one means `all`, the side that erases more), blank lines and `#` comments allowed. Ids and choice codes only: never an address, a handle or a name. Two sources:

1. Production's `audit_log`, while it survives: every deletion request wrote a `user.delete` row (a replay writes its own, marked `replay`). On the VM, read-only, printing ids and choices only, for the rows after the snapshot's time (the `started` time of the snapshot in `restic snapshots`, UTC; replace the timestamp):

```bash
mjkc exec -T db psql -X -At -U postgres -d mjk -c "
  SELECT target_id || ' ' || coalesce(detail->>'choice', 'all') FROM audit_log
  WHERE action = 'user.delete' AND NOT coalesce((detail->>'replay')::boolean, false)
    AND at > '2026-12-01 01:43:00+00' ORDER BY at" > /root/deletions.txt
wc -l /root/deletions.txt
```

2. For a full loss, the owner's deletion mails: the deletion job mails the owner "<id> deleted <time> (<choice>)". Copy each id and its choice into the file, one per line; the owner keeps these mails for 35 days (the backups age out in 35 days, A§17.6). An id that is not in the restored database is harmless (`absent`).

A banned member who asks by email for erasure is one more line in the file (the system may delete a banned account; the member cannot): add `<id> all`, or run the same command later with just that line.

**In the drill:** check the list against the drill database, which holds the snapshot's state, so that the ids that existed at the snapshot show up and the ones created after it do not (counts only):

```bash
# the ids file lives on the VM; on the workstation, load it into a shell variable and count
IDS=$(cut -d' ' -f1 /path/to/deletions.txt | tr '\n' ' ')
for id in $IDS; do
  docker exec drill-pg psql -X -At -U postgres -d drill -c "SELECT count(*) FROM app_user WHERE id = '$id'"
done | sort | uniq -c       # 1 = held by the snapshot (will be replayed), 0 = created after it (absent)
```

An id that is neither (a typo) shows as 0 too; compare the number of lines of the file with the number of deletion mails. The drill needs no more: do not run the replay against the drill database (it has no logins and no worker).

## 7. Clean up, and the report

```bash
docker rm -f drill-pg; docker network rm drill-net; unset PW
rm -rf "$D" /tmp/counts-drill.txt /tmp/counts-prod.txt /tmp/schema-drill.sql
```

Report (in the PR for P1e, later in your notes; the status panel shows the last drill from P3c): the snapshot id and time; the result of each check above (counts equal, excluded tables empty, originals match or "none yet"); the elapsed time of §1 to §5, which is your RTO figure for A§17.6; anything unexpected. Do the drill again once a month.

## A real restore

The order matters: nothing may serve a deleted member's data, and no derivative may be rebuilt from a restored original, until the replay has finished (A§17.6; no derivative rebuild exists yet [U]). Use it when production is lost. The restored database comes back with the members who deleted their account since the snapshot, and the worker removes them again.

1. **Reinstall** with `docs/runbooks/install.md` (§4 to §6) up to the first deploy. Then stop what serves the public and keep it stopped, and stop the timers that would start it again or copy the restored data before the replay:

```bash
systemctl disable --now mjk-update.timer mjk-tick.timer mjk-backup.timer
systemctl list-timers --all 'mjk-*'     # none of the three is listed as active
mjkc stop cloudflared caddy api ssr worker
mjkc ps --all     # only db is running
```

   - `mjk-update.timer` deploys `current.env` every 10 minutes, which starts every service.
   - `mjk-tick.timer` restarts unhealthy containers and, when it finds the `firewall-stopped` marker (after a reboot whose table load failed), runs `docker compose up -d`, which would start `caddy`, `cloudflared`, `api` and `ssr` on the restored database (security review L7).
   - `mjk-backup.timer` would put the restored database, deleted members included, into a new snapshot that lives 35 days.

   All three stay off until step 5 has exited 0. `mjk-firewall.service` and `mjk-egress.service` are not timers and stay as they are. Without `mjk-tick` nothing refills the worker's egress set: if the worker cannot reach R2 in step 5 (`store_unavailable` in its log), run `systemctl start mjk-egress.service` once.

2. **Restore the files and the dump** as in §1 (workstation), copy `mjk.dump` and the originals to the VM, and put the originals under `/srv/mjk/originals` (owner and mode as `install.md` §4 made the directory). Restore the dump into the migrated, empty `mjk` database; owners and grants come back with it (the five logins exist):

```bash
mjkc exec -T db pg_restore -U postgres -d mjk --clean --if-exists --exit-on-error < /root/restore/mjk.dump
```

[U box] this exact `pg_restore` over a migrated schema is not drilled yet; if it refuses, drop and recreate the database `mjk` as the superuser first and restore into the empty one.

3. **Build the ids file** (§6) as `/root/deletions.txt`, from production's `audit_log` if it survived, otherwise from the owner's deletion mails.

4. **Replay**, with `cloudflared`, `caddy` and `api` still stopped. It requests each account in the file as the system (the account turns `deleted` and the member's sessions go), and also re-queues every account the restored database holds as `deleted` whose job the dump left out (`job` is not dumped). It prints one line of counts and no id:

```bash
mjkc --profile tools run --rm -T admin deletion replay --ids-file - < /root/deletions.txt
# {"requested":3,"queued":0,"absent":1}
```

   Exit 64: a line of the file is malformed (the message names its number); nothing was changed. Run it again after the fix; a second run is safe (`absent` or `queued`, never twice the work).

5. **Start the worker** (it does the deletions: photos in R2, originals, rows; the admin role holds no R2 key) and wait:

```bash
mjkc up -d --no-deps worker
mjkc --profile tools run --rm -T admin deletion replay --wait --timeout-s 3600
echo $?
```

   Exit 0: no `account_delete` job is queued or running and none failed. Exit 70: a job failed; read `mjkc logs worker` for the fixed code, fix it, run `deletion replay --wait` again (it re-queues nothing that is open). Exit 75: the timeout; the worker is still busy or stopped, run `--wait` again.

6. **Only then start the rest**: `mjkc up -d`, `systemctl enable --now mjk-update.timer mjk-tick.timer mjk-backup.timer`, check with `systemctl list-timers 'mjk-*'` that all three are listed again, and check the site as in `install.md` §7. Do not start `caddy`, `cloudflared` or `api` before step 5 has exited 0, and do not rebuild any derivative from the restored originals before it.

The replay sends no mail: neither the member's confirmation nor the owner's line (both went out the first time). Keep the deletion mails for 35 days, as long as the oldest backup lives. Note the time of the restore and the number of replayed accounts in your log; the audit log holds a `user.delete` row (marked `replay`) and a `user.erased` row per account.

## 8. Mark the drill

The admin status panel shows the last drill from `/srv/mjk/state/guard/drill`, and goes red when it is old or failed. On the VM, as root, as the last step, with the outcome of the report above:

```bash
mjk-mark drill ok      # every check passed
mjk-mark drill fail    # a check failed, or you stopped before the end
```

It writes the time and `ok` or `failed` and nothing else. The nightly backup marks `guard/backup` itself (`mjk-backup.service`).
