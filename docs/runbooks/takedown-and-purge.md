# Runbook: an urgent takedown and the edge purge

For the owner, who moderates alone. Background: A§12 ("Removal"), A§17.7 (Cloudflare), ADR-0008, ADR-0010, `docs/runbooks/art18.md`, `docs/runbooks/csam.md`, `docs/runbooks/backup-erasure.md` and `docs/runbooks/photos.md`. This runbook is internal; the texts the site sends cite no article (owner Q13). The code wins where this text differs: `apps/server/src/api/admin/{media,queue,actions,notices}.ts` and `packages/contracts/src/admin/moderation.ts`. From P3c PR 2 on you work on the admin screens (`https://admin.<domain>`, behind Cloudflare Access), not in the browser console.

## 1. When this applies

Every removal deletes the photo's variants from R2 and its original from the VM (`media_delete`), but `media.<domain>` is cached at Cloudflare's edge for up to 4 hours after the objects are gone. Most removals need nothing more than the removal: do §3 and stop.

Do the edge purge (§4) as well when the copy cannot stay visible for up to 4 hours:

- child sexual abuse material (also follow `csam.md`);
- a threat to a person's safety, or another urgent Art. 18 case (`art18.md`);
- a court order or a legal demand with a deadline;
- a privacy notice about a photo that cannot wait (a person's home, a child, a document).

Do the backup erasure (§5) only when the original cannot wait about 35 days to age out of the backups.

## 2. Before the removal: write down what the purge needs

Once `media_delete` has run, the photo's row is gone, and with it the `public_key` and the widths. Write down, in your own private notes (never in the repository, an issue, a chat or a log), for each photo:

- its `public_key` and its published `widths` (400, 1200 and 2000 at most, plus its own width when it is narrower);
- the notice's id, if there is one.

Where to read them: the notice screen shows the photo (Notices, open the notice) and, for a published photo, the public review JSON lists them without loading any image: `https://<domain>/api/v1/reviews/<review id>` (`public_key` and `widths` per photo). A photo still pending is not published, has no edge copy and needs no purge.

Do not download, copy, screenshot or forward the image (§6).

## 3. The removal on the admin screens

The admin screens are in Dutch; the English label follows each in brackets. From a notice: "Meldingen" (Notices), open the notice, "Besluit" (Decision) "Maatregel genomen" (Action taken), "Nu een maatregel nemen" (Take an action now), pick the removal of the reported photo (`remove`; a photo still waiting for review takes `reject`), "Soort reden" (Kind of ground) `law`, a ground, one plain sentence of facts, "Besluit opslaan" (Save decision). A notice that is about a review with photos: remove each photo by its own action first, then the review (a review removal takes its photos down but blocks no hash).

Without a notice (a court order, a message to you): "Leden" (Members), find the member, and take the action there; or "Foto's" (Photos) for a photo in the queue.

The screen tells you when the same file is on other photos (`same_file`: "Hetzelfde bestand staat bij n andere foto('s)", the same file is on n other photos). Remove each of those with its own action, so each member gets their own statement of reasons; each one's `public_key` and widths go on your list (§2) too.

A second notice about a photo that is already removed is decided with "Eerdere maatregel" (Earlier action) and the removal's action: it takes no new action.

Check the result in "Logboek" (Audit log): the row of your decision or action (`notice.decide`, or `moderation.remove` / `moderation.reject`), and on the member's screen ("Leden") the action in their list. Check that the review page no longer shows the photo; "Foto's" (Photos) lists only photos that wait for review, so a rejected one leaves it. No screen counts removed photos: the worker deletes the R2 objects, the files and the row within minutes (`media_delete`), and the 10-minute purge queues that job again for a photo still `removed` after an hour with no delete job queued or running (`photos.md` §4).

## 4. The edge purge

In the Cloudflare dashboard, for the zone of `<domain>`: Caching, Configuration, Purge Cache, Custom Purge, Purge by URL. For each photo, enter every URL, both formats, for each published width:

```
https://media.<domain>/p/<public_key>/<width>.avif
https://media.<domain>/p/<public_key>/<width>.webp
```

For example, a photo with the widths 400, 1200 and 2000 is six URLs. Purge them all in one request (the dashboard takes several per request). No API token exists for this in v1: a scoped purge token for the worker is [U] (owner Q4); until then the dashboard is the way. Never purge everything: the basemap tiles share the bucket's host.

Check afterwards, from your workstation, that each URL answers 404:

```bash
curl -sI https://media.<domain>/p/<public_key>/1200.avif | head -5
```

Expect `HTTP/2 404`. A still-cached copy shows `HTTP/2 200` with `cf-cache-status: HIT` (and an `age` header); then the purge did not take: check the URL's spelling (the key, the width, the format and the host must match exactly), purge again and re-check. A `200` with `cf-cache-status: MISS` or `DYNAMIC` means the object still exists at R2: the `media_delete` job has not run (`photos.md`); purge again only after it has.

## 5. The original in the backups

The nightly backup may hold the original for about 35 days. When that cannot wait, follow `docs/runbooks/backup-erasure.md` from its §2 the same day (it first checks on the VM that `media_delete` removed the original).

## 6. What never to do

- Download, open on a shared screen, copy, screenshot or forward the image, or keep a copy "as evidence": the authorities ask for what they need through their own channel.
- Paste URLs, `public_key`s, notice content or any part of an image into an issue, a pull request, a chat, a log or a command line that is recorded.
- Purge by wildcard or purge everything, or skip the 404 check.
- Restore a photo, unblock its hash or unban the member to "fix" a mistake without reading the appeal flow (`art18.md`).
