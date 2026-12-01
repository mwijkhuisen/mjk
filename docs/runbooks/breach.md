# Runbook: a personal-data breach

For the owner, the controller (GDPR Art. 33, 34; A§13.2). A breach is any security incident that destroys, loses, changes or discloses personal data, or gives someone access to it who should not have it: a leaked database dump or backup key, a stolen session or admin device, a bug that showed one member's private data to another, a mail sent to the wrong address, a processor's breach. Status: concept (P3d, 2026-12-01), for the owner's approval after A9.

The clock: **report to the Autoriteit Persoonsgegevens (AP) within 72 hours** of becoming aware of it, unless the breach is unlikely to result in a risk to people's rights and freedoms (Art. 33(1)). Tell the members concerned **without undue delay** when the risk is high (Art. 34). Record **every** breach, reported or not (Art. 33(5)).

**This repository is public.** The breach record, the AP's reference and anything that names a person never go into git, an issue or a PR: keep them in the owner's private notes or password manager.

Shorthand on the VM, as in `docs/runbooks/incident.md`:

```bash
mjkc() { docker compose -p mjk -f /etc/mjk/compose.yaml --env-file /srv/mjk/state/current.env "$@"; }
```

## 1. Contain (the first hour)

Stop it getting worse before you understand it. Pick what fits:

| What happened | First step |
|---|---|
| Unknown, ongoing, or a compromised container | Take the site off the internet: `mjkc stop cloudflared` (the site answers Cloudflare's 5xx; nothing reaches the stack). The admin host goes with it |
| A leaked secret (an `app_keys` key, a database password, an R2 or Lettermint token, the tunnel token, the restic password) | `docs/runbooks/secrets-rotation.md`, the section of that secret. If session tokens may have leaked too (a dump of `session` holds only their hashes, but a memory or traffic leak would not), end every session: `DELETE FROM session` as the superuser |
| A stolen member session or account | Sign the member out everywhere (admin host: the member's sessions, or `DELETE FROM session WHERE user_id = …` as the superuser) and, if the account is abused, ban it on the admin host (a `ban` action with its statement of reasons) |
| A stolen admin device or Access login | Remove the person from the Access application in Cloudflare's dashboard, then end their admin-host sessions; check `GET /api/admin/audit` for what they did |
| A bug that shows private data | Pause posting if it involves content (admin host, `PUT /posting`), or take the site off the internet; fix forward with a normal PR, or roll back (`docs/runbooks/update.md`) |
| A published photo that must not be public | `docs/runbooks/takedown-and-purge.md` (remove, purge by URL); in a backup: `docs/runbooks/backup-erasure.md` |
| A processor's breach (Cloudflare, Lettermint) | Read their notice; it counts as your awareness from the moment it reaches you (`docs/legal/processors.md`) |

Keep evidence: do not delete logs or rows you will need to judge what happened. The logs hold fixed codes and ids only (invariant 8), so they are safe to read and keep.

## 2. Assess (within the first day)

Write down, privately:

1. **When** it started, when it was found, when it was contained (UTC).
2. **What data:** which tables or files (A§8, `docs/legal/art30-register.md`): emails, handles, private visits or notes, IP addresses, photos, notices' explanations and names, password hashes (argon2id), session or code hashes. Sealed values and HMACs are useless without `app_keys`.
3. **Whose and how many:** members, notifiers, visitors. Count with read-only queries; never copy personal data into a note.
4. **The risk** to the people: identity or account takeover (emails plus a weak password), exposure of private visits or notes, a home location (photos are stripped of GPS; near-me positions are never stored), embarrassment, discrimination. Encrypted backups whose key did not leak carry little risk.
5. **Is it over?** Contained, fixed, the cause known?

## 3. Report to the AP (within 72 hours, unless the risk is unlikely)

- The AP's online form for data breaches ("Datalek melden", via autoriteitpersoonsgegevens.nl). Report what you know; Art. 33(4) allows the rest in phases.
- The form asks: the controller (the operator's name and email, as on `/contact`), what happened and when, the categories and approximate numbers of people and records, the likely consequences, the measures taken and planned, and whether the people are or will be told.
- Keep the AP's reference privately.
- Not reporting: write down why the risk is unlikely (Art. 33(5)), with the facts of §2.

## 4. Tell the members (when the risk is high)

- Without undue delay, in plain language, in NL and EN: what happened, what data, what it means for them, what we did, what they should do (change a password, check their passkeys and sessions on the account page), and the contact address.
- Through the mail budget: Lettermint's plan caps the month at `MJK_MAIL_CAP` (A§17.7). For a few members, send from the contact mailbox by hand; for many, raise the plan first. A notice on the site (a short text on `/privacy` or the home page, through a normal PR) when individual mails would take too long (Art. 34(3)(c)).
- Not needed when the data was unintelligible to the recipient (encrypted, key not leaked) or the risk is no longer likely (Art. 34(3)).

## 5. Afterwards

- The record (privately): the facts, the effects, the measures, the AP's reference or the reason for not reporting.
- The cause fixed in a PR, with a test; ARCHITECTURE.md A§16.2 gains or changes the threat row; this runbook changes if a step did not work.
- Review `docs/legal/art30-register.md` and `processors.md` if a processor or a data category was involved.
