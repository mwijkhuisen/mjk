# Terms versions

Each version of `/voorwaarden` (`/en/terms`) is `TERMS_VERSION` in `packages/contracts/src/auth.ts`. A member who accepted an older version gets 403 `terms_required` on every route that creates public content until they accept the current one (`POST /api/v1/me/terms`, the account page or the form that hit the 403). A material change:

1. changes the texts (`apps/web/messages/{nl,en}.json`, `terms_*`) and bumps `TERMS_VERSION` to the date it takes effect, in one PR, with a line below;
2. after the deploy, the owner runs `admin terms announce` (it queues the announcement job: a few mails an hour in the 70 % tier of the mail budget, waiting over the cap, A§17.7);
3. a correction that changes no rule (a typo, a link) keeps the version and gets no line.

| Version | Took effect | What changed | Announced |
|---|---|---|---|
| `2026-11-27` | P2a (sign-up) | The placeholder accepted at sign-up while `/voorwaarden` said "follows soon"; only the owner's accounts accepted it | – |
| `2026-12-01` | P3d (#23) | The first full terms: who runs the site, the account (one per person, 16+, invite during the beta), content and photo rules, the upload licence, moderation and human review, notices and appeals, consequences, how changes are announced. A concept until the owner approves it after A9 | Not needed: only the owner's accounts exist; they re-accept once |
