# Runbook: a notice about child sexual abuse material

For the owner, who moderates alone. Background: A§12 (photos, `blocked_hash`), A§13.1 (notices, the `csam` category), ADR-0010, `docs/runbooks/art18.md` (the model for the admin requests below) and `docs/runbooks/backup-erasure.md`. This runbook is internal; the texts the site sends to members and notifiers cite no article (owner Q13). The code wins where this text differs: `apps/server/src/api/admin/`, `apps/server/src/moderation/actions.ts` and `packages/contracts/src/admin/moderation.ts`.

A `csam` notice is urgent: `GET /api/admin/notices` lists it with `urgent: true` and `runbook: "csam"`, and every admin gets a fixed alert mail ("a notice needs you now", at most one per 6 hours). The mail holds no notice content. A `csam` notice may be anonymous (no name, no email), so there may be no one to send a decision to. Do this at once, the same hour if you can.

## 1. Open the notice, not the image

Until the admin screens arrive (P3c PR 2), open the JSON in a browser that is signed in on the admin host (Cloudflare Access, then the admin sign-in):

- the queue: `https://admin.<domain>/api/admin/notices`
- one notice: `https://admin.<domain>/api/admin/notices/<notice id>`

Read the explanation and the target. Write down, in your own private notes (never in the repository, an issue or a log):

- the notice's id (the reference for the authorities);
- the target: for a photo, its `id`, `public_key`, `width` and `review_id`; for a review, its `id`. A review's live photos, with their ids, `public_key`s and published `widths`, are in its public JSON, `https://<domain>/api/v1/reviews/<review id>` (no image is loaded); a photo still pending is not listed there and is reported by its own id;
- the uploader: the removal's answer in §2 names them as `affected_handle`. The ban in §3 needs the member's id, which the admin JSON does not show yet [U P3c PR 2: the admin screens show it; until then the owner looks it up on the VM].

Write the `public_key` and the widths down **before** the removal: the `media_delete` job deletes the photo's row, and you need them for the edge purge in §5.

Do not open, download, copy, screenshot or forward the image beyond what the removal needs. You do not need to see it to remove it: the notice, the category and the target are enough to act. Never open it on a shared screen or device.

## 2. Remove the photo under the law

Remove the photo itself, with `target_kind: 'media'`, ground `law` / `csam`: that writes the photo's sha256 to `blocked_hash` (no upload of the same file is accepted again), marks it `removed`, ends the uploader's trust, mails the uploader a statement of reasons, and queues `media_delete`, which deletes every variant from R2 and the original from `/srv/mjk/originals`. If the notice is about a review that carries the photo, remove each photo by its own id first (a review removal takes its photos down but blocks no hash), then the review.

Paste this in the browser's console on the admin origin (`https://admin.<domain>`; same origin, so Access's cookie and the Origin check apply). Placeholders in `<angle brackets>`:

```js
await fetch('/api/admin/notices/<notice id>/decision', {
  method: 'POST',
  credentials: 'same-origin',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    decision: 'action_taken',
    action: {
      target_kind: 'media',
      target_id: '<photo id>',
      type: 'remove',
      ground_kind: 'law',
      ground_ref: 'csam',
      facts: '<one plain sentence: the photo was reported and removed as child sexual abuse material>',
    },
  }),
}).then(async (r) => [r.status, await r.json()]);
```

A photo still waiting for review (`state: "pending_review"`) takes `type: 'reject'` instead of `remove`. Expect 200 with the action in the answer. `same_file` lists other live photos with the same file: remove each with its own request to `POST /api/admin/actions` (the same `action` object with that photo's id), so each gets its own statement.

A second notice about a photo that is already removed is decided with the removal's id, which takes no new action:

```js
await fetch('/api/admin/notices/<second notice id>/decision', {
  method: 'POST',
  credentials: 'same-origin',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ decision: 'action_taken', action_id: '<the removal action id>' }),
}).then((r) => r.status);
```

Expect 204.

## 3. Ban the uploader

```js
await fetch('/api/admin/actions', {
  method: 'POST',
  credentials: 'same-origin',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    target_kind: 'user',
    target_id: '<member id>',
    type: 'ban',
    ground_kind: 'law',
    ground_ref: 'csam',
    facts: '<one plain sentence of facts>',
  }),
}).then(async (r) => [r.status, await r.json()]);
```

No `until`: the ban is permanent. Expect 201. The ban revokes every session of the member and mails them a statement of reasons. Check both actions in `https://admin.<domain>/api/admin/actions?target=media:<photo id>` and `?target=user:<member id>`.

## 4. Report it to the authorities

[U A9: the reporting contacts] (owner Q10). Give them the notice's id, the photo's id and the time of the upload and of the removal; nothing else leaves the site unless they ask for it through the proper channel. Keep a private note of when you reported it and to whom, in your own notes, never in the repository, an issue or a log.

## 5. Purge the edge copy

`media.<domain>` is cached at Cloudflare's edge for up to 4 hours after the objects are gone. Purge the photo's URLs by URL in the Cloudflare dashboard (Caching, Configuration, Custom Purge, URL): every `https://media.<domain>/p/<public_key>/<w>.avif` and `…/<w>.webp`, for each `<w>` in the photo's `widths` (400, 1200 and 2000 at most, plus its own `width` when it is narrower; A§12). A scoped purge token for scripting this is [U] (owner Q4); until then the dashboard is the way. Then check that each URL answers 404:

```bash
curl -sI https://media.<domain>/p/<public_key>/1200.avif | head -1
```

## 6. Erase the original from the backups

The nightly backup may hold the original. Follow `docs/runbooks/backup-erasure.md` from §2 (check on the VM that `media_delete` has removed the original first), the same day.

## 7. What never to do

- Open, download, copy, screenshot or forward the image, or keep a copy "as evidence": the authorities ask for what they need through their own channel.
- Restore the photo, unblock its hash or unban the uploader.
- Reply to the notifier with details of the member, or to the member with details of the notifier.
- Paste notice content, ids together with the category, or any part of the image into an issue, a pull request, a chat or a log.
- Leave the edge copy or the backup copy for later.
