# Processors

Status: concept (P3d, 2026-12-01), for the owner's approval after the A9 assessment (`assessment.md`). The Art. 30 register (`art30-register.md`) refers to this file. Sources: ARCHITECTURE.md A§13.2, A§17, owner actions A2 and A4 (PHASES §4). A change of processor, service or DPA version updates this file and `/privacy` in the same PR.

The controller is the operator named on `/contact` (a private person; `MJK_CONTROLLER_NAME`, `MJK_CONTACT_EMAIL`). The database, the application, the originals and the work files run on a server the operator manages: no processor is involved there.

| | Cloudflare, Inc. | Lettermint |
|---|---|---|
| **Service** | DNS for `<domain>`; the tunnel (cloudflared) from Cloudflare's edge to the server; Access in front of `admin.<domain>` (one-time PIN to the staff's email); R2 object storage: `mjk-media` (published photo derivatives and the basemap tiles, served as `media.<domain>`) and `mjk-backup` (the nightly restic repository); the CSAM Scanning Tool on the zone; one rate-limiting rule on `/api/v1/auth/*`; the edge cache under the Cache Rules of A§17.7 | Sending the site's transactional email over its API (codes, account notices, the export notice, the deletion confirmation, moderation mails, invites, the terms announcement, the owner's deletion lines) |
| **Personal data** | Every request to the site: the IP address, the request line and headers (the session cookie included; Cloudflare terminates TLS); the staff's email addresses for Access; published photos (re-encoded, no metadata); the encrypted backups, which hold a dump of the whole database and the photo originals (restic encrypts them with a key Cloudflare does not hold) | The recipient's email address; the mail's text (codes, notices; never submitted text of another person); sending metadata |
| **Data subjects** | Every visitor; members; staff; notifiers | Members; invited people; notifiers who gave an address; the operator |
| **Location** | Cloudflare's global network; the R2 buckets in the EU jurisdiction (A2) | EU |
| **Transfer outside the EEA** | Yes (a US company): the EU-US Data Privacy Framework (adequacy decision of 10 July 2023, upheld by the General Court on 3 September 2025; appeal pending, C-703/25 P) and the standard contractual clauses 2021/914 in the DPA (§6.2(a)) | None |
| **DPA** | The Cloudflare Data Processing Addendum, version 6.4, effective 2026-04-03, incorporated by reference by §6.1 of the Self-Serve Subscription Agreement (last updated 2025-09-12), which has no plan distinction, so it covers the Free plan; recorded by the owner on 2026-11-26 (A2) | Lettermint's data processing agreement, accepted in A4. **[owner: record its version and date here]** |
| **Breach notice to us** | Per the DPA (see `docs/runbooks/breach.md`) | Per its DPA (see `docs/runbooks/breach.md`) |

## Not processors of personal data

- **healthchecks.io** (A8): receives the worker's and the backup's pings, a URL with the ping key and no personal data.
- **GitHub** (code, CI, the GHCR images): no member data ever reaches it; CI never calls Lettermint, R2 or Cloudflare (invariant 9).
- **Wikidata, the RCE, Wikimedia Commons, Protomaps**: the worker fetches public museum data and tiles from them; nothing about a member is sent.
- **The Autoriteit Persoonsgegevens**: linked from `/privacy` as a normal link; the site never contacts it.
