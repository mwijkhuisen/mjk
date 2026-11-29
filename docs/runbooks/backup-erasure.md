# Runbook: erasing one file from every backup snapshot

For the owner. Background: A§17.6 ("Erasing one file from the backup"), ADR-0011, `docs/runbooks/backup.md`. Commands run from your workstation unless marked "on the VM" (as root there). The restic password, the workstation key and the R2 Admin token come from the password manager: load the environment as `backup.md` §4 does (`RESTIC_REPOSITORY`, `RESTIC_PASSWORD_FILE`, `AWS_SHARED_CREDENTIALS_FILE`, `RESTIC_KEY_HINT`), set `HISTFILE=` first, and never type a token into a command line. Nothing here goes on the VM: the restic password, the workstation key and the Admin token never live there.

The bucket's lock rules are no WORM: the Admin token can lift them (A§17.6). While they are off, the VM's key could delete history, so keep that window short (§9).

## 1. When

CSAM, a court order or another removal that cannot wait for the 28-day lock plus the retention to age the file out (about 35 days). Otherwise do nothing: the file leaves the backups by itself.

## 2. The photo is already gone from the site and the VM

Remove it through moderation first (`docs/runbooks/art18.md` is the model for the admin request; the `media_delete` job deletes the variants and the original). Then, on the VM, check that the original is gone; this prints a count and must print `0`:

```bash
find /srv/mjk/originals -name '<original file name>*' | wc -l     # on the VM
```

If it prints 1, the `media_delete` job has not run: look in `docs/runbooks/photos.md`, and do not go on.

## 3. Find the file inside the snapshots

```bash
restic find '<original file name>'
```

Write down each snapshot id it lists and the full path inside the snapshot (the originals as backed up: `/srv/mjk/originals/<…>/<name>`). Use that exact path in §6. The output holds file names and snapshot ids only, no keys.

## 4. Stop the nightly backup

```bash
systemctl stop mjk-backup.timer          # on the VM
systemctl is-active mjk-backup.service   # on the VM; must not print "active"
systemctl list-timers mjk-backup.timer --no-pager | head -3   # on the VM; no next run
```

If the service is running, wait for it to end (`journalctl -u mjk-backup.service -n 20 --no-pager`): the prune needs the repository's exclusive lock.

## 5. Lift the lock rules on `data/`, `index/` and `snapshots/`

In the Cloudflare dashboard with the Admin token: R2, `mjk-backup`, Settings, Object lock rules. First write down every rule exactly as it is (prefix and retention). It must match A§17.6 and `backup.md` §1:

- `data/`, `index/`, `snapshots/`: retain 28 days (2,419,200 s), one rule each
- `keys/` and `config`: retain indefinitely

Before you delete them, plant one canary under `data/` on the VM, with `backup.md` §5's `r2` helper (its setup block first), and keep `$S` for §8:

```bash
S=$(date +%s); r2 PUT "$B" "data/00/erasure-test-$S" --data-binary canary    # on the VM; 200
```

Then delete only the three 28-day rules. Never touch `keys/` or `config`. Record the time.

## 6. Rewrite the snapshots, then prune

Try each with `--dry-run` first and read it. Replace `<path>` with §3's exact path, and repeat the rewrite until `restic find` shows nothing (one `rewrite` handles every snapshot that matches the filters, but its host, tag or path filters can leave some out):

```bash
restic rewrite --exclude '<path>' --forget --dry-run
restic rewrite --exclude '<path>' --forget
restic prune --max-unused 0
```

`--forget` removes the old snapshots instead of tagging them `rewrite`; without it the old snapshots keep the file. `--max-unused 0` removes every unused blob (the default tolerates 5 %, which could leave the file's data behind). The prune takes the exclusive lock and can take a while.

## 7. Prove it

```bash
restic find '<original file name>'     # must list no snapshot
restic check
```

`restic check` must end with `no errors were found`. Write down that both passed.

## 8. Put the rules back

Re-create the three 28-day rules (`data/`, `index/`, `snapshots/`, 2,419,200 s each) exactly as written in §5. Compare the dashboard's list with A§17.6's and `backup.md` §1: five rules, `keys/` and `config` untouched. Then, on the VM:

```bash
systemctl start mjk-backup.timer         # on the VM
systemctl start mjk-backup.service       # on the VM; waits for the lock, then runs
journalctl -u mjk-backup.service -n 30 --no-pager
```

Expect `backup_done`. Check that healthchecks.io shows `mjk-backup` green.

Then prove the re-created rules hold for objects written **before** them too, with the canary of §5 (on the VM, the same shell or `S` set again):

```bash
r2 DELETE "$B" "data/00/erasure-test-$S"    # on the VM; expect a 4xx: the rule holds for the old object
```

A 2xx means the rules do not cover the objects that were in the bucket while they were off [U box]: then every snapshot is unprotected until its objects age past what a new rule covers. Stop, and record it in A§17.6 and ADR-0011 before any other step.

## 9. Keep the window short

The window runs from §5 to §8. While the rules are off, the VM's key could delete history, and no nightly backup runs. Do §5 to §8 in one sitting, and do §2 to §4 before you start.

## 10. [box] evidence (PHASES P3c)

Run this once on a test photo's original (a photo of a test member, published, then removed). In the PR, paste: the `restic find` output before and after (§3, §7), the lock rules before and after (§5, §8), the canary's refused delete (§8), and the next backup's result (§8). Leave out keys, tokens, the account id and the paths of real members.

[U box] The flags were checked against `restic help rewrite`, `restic help prune` and `restic help find` of restic 0.19.1 (`--exclude`, `--forget`, `--dry-run`, `--max-unused 0`). Not run against the locked bucket: whether Cloudflare applies a re-created rule to objects already there (§8's canary settles it), and whether the prune under the lifted `index/` rule works (to be settled by §10's run).
