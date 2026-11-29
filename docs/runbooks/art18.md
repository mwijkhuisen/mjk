# Runbook: a notice about a threat to someone's life or safety

For the owner, who moderates alone. Background: A§13.1 (notices, the `threat` category, DSA Art. 18), ADR-0010. This runbook is internal and may name the article; the texts the site sends to members and notifiers cite no article (owner Q13). The code wins where this text differs: `apps/server/src/api/admin/` and `packages/contracts/src/admin/moderation.ts`.

A `threat` notice is urgent: `GET /api/admin/notices` lists it with `urgent: true` and `runbook: "art18"`, and every admin gets a fixed alert mail ("a notice needs you now", at most one per 6 hours). The mail holds no notice content. Do this the same day.

## 1. Open the notice

Until the admin screens arrive (P3c PR 2), open the JSON in a browser that is signed in on the admin host (Cloudflare Access, then the admin sign-in):

- the queue: `https://admin.<domain>/api/admin/notices`
- one notice: `https://admin.<domain>/api/admin/notices/<notice id>`

Read the notifier's explanation and the target "as reported" (the text as it stood when the notice came in). Note the notice's id: it is the reference for the police.

## 2. Judge it

Does it describe a threat to someone's life or safety (a person, a place, a time)?

- Imminent (it is happening or about to): call 112.
- Otherwise: report it to the police, by the non-emergency number 0900-8844 [U owner: check on politie.nl] or by the online report on politie.nl [U owner: check on politie.nl]. Give them the notice's id and what the item says.

Keep a private note of when you reported it and to whom, in your own notes, never in the repository, an issue or a log.

## 3. Act on the item

Remove it, and consider a ban. Both are one request each to `POST /api/admin/actions`, or, for the notice, one `POST /api/admin/notices/<notice id>/decision`. Until the screens arrive, paste this in the browser's console on the admin origin (`https://admin.<domain>`; same origin, so Access's cookie and the Origin check apply). Placeholders in `<angle brackets>`; `target_kind` is `review`, `media`, `profile` or `user`:

```js
await fetch('/api/admin/notices/<notice id>/decision', {
  method: 'POST',
  credentials: 'same-origin',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    decision: 'action_taken',
    action: {
      target_kind: 'review',
      target_id: '<target id>',
      type: 'remove',
      ground_kind: 'law',
      ground_ref: 'threat',
      facts: '<one sentence of facts: what the item says and why it is a threat>',
    },
  }),
}).then(async (r) => [r.status, await r.json()]);
```

A ban of the author, if you decide on one (`type` is `ban` only with `target_kind: 'user'`; `until` is optional, an ISO date-time):

```js
await fetch('/api/admin/actions', {
  method: 'POST',
  credentials: 'same-origin',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    target_kind: 'user',
    target_id: '<member id: target.user_id of the notice>',
    type: 'ban',
    ground_kind: 'law',
    ground_ref: 'threat',
    facts: '<one sentence of facts>',
  }),
}).then(async (r) => [r.status, await r.json()]);
```

Expect status 200 for the decision and 201 for the ban, each with the action in the answer (`same_file` lists other live photos with the same file: remove each with its own action). The removal keeps the text for the record (`removed_text`) and mails the member a statement of reasons; the notifier gets the decision mail. Check the action in `https://admin.<domain>/api/admin/actions?target=<kind>:<target id>`.

## 4. A threat in a notice about something that is not on the site

If the explanation itself threatens someone and the reported item does not: the police first (§2, with the notice's id and the explanation), then decide the notice `no_action`:

```js
await fetch('/api/admin/notices/<notice id>/decision', {
  method: 'POST',
  credentials: 'same-origin',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ decision: 'no_action' }),
}).then((r) => r.status);
```

Expect 204 (no body).

## 5. What never to do

- Reply to the notifier with details of the member.
- Forward the text anywhere except in the police report.
- Paste notice content into an issue, a pull request, a chat or a log.
