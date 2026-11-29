-- migrate:up
-- P3c (A§8, A§13, ADR-0010; D10, D13): notices and appeals under the DSA, the moderation actions with their
-- statement-of-reasons data, the profile restriction, the audit purge and the ban lifter. The CHECKs match
-- the contracts and are the last line behind the zod schemas. mjk_ssr gets no table here (A§8). Nobody gets
-- TRUNCATE, REFERENCES or TRIGGER. Free text uses P3a's rule: no control or bidi characters, written as ARE
-- escapes in the literal, never as raw characters (see review.body in 20261129000001_reviews.sql).

-- A notice (Art. 16) or an appeal (Art. 20). target_id is polymorphic, so it has no foreign key: a notice must
-- outlive its target (a deleted review, a deleted account). An appeal targets a moderation action or the
-- notice that was decided; it carries no notifier (the member is signed in) and no good-faith statement.
-- csam notices may be anonymous (Art. 16 (2)(c)); every other notice names and mails the notifier, who gets
-- the acknowledgement and the decision (Art. 16 (4), (5)).
-- explanation is 1 to 5,000 code points with the review-body rule. notifier_name has the same rule but also
-- refuses a newline (the range starts at U+0001, so it covers U+000A).
CREATE TABLE notice (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  target_kind text NOT NULL CHECK (target_kind IN ('review', 'media', 'profile', 'moderation_action', 'notice')),
  target_id uuid NOT NULL,
  category text NOT NULL CHECK (category IN (
    'copyright', 'portrait', 'privacy', 'defamation', 'csam', 'threat', 'other_illegal', 'terms', 'appeal'
  )),
  explanation text NOT NULL CHECK (
    char_length(explanation) BETWEEN 1 AND 5000
    AND explanation !~ '[\u0001-\u0009\u000B-\u001F\u007F-\u009F\u2028\u2029\u202A-\u202E\u2066-\u2069]'
  ),
  notifier_name text CHECK (
    char_length(notifier_name) BETWEEN 1 AND 100
    AND notifier_name !~ '[\u0001-\u001F\u007F-\u009F\u2028\u2029\u202A-\u202E\u2066-\u2069]'
  ),
  notifier_email text CHECK (
    char_length(notifier_email) BETWEEN 3 AND 254
    AND notifier_email = lower(notifier_email)
    AND position('@' IN notifier_email) > 0
    AND notifier_email !~ '[[:space:]]'
  ),
  good_faith boolean,
  locale text NOT NULL CHECK (locale IN ('nl', 'en')),
  received_at timestamptz NOT NULL DEFAULT now(),
  ack_sent_at timestamptz,
  decision text,
  decided_at timestamptz,
  decision_sent_at timestamptz,
  CONSTRAINT notice_appeal_target CHECK ((category = 'appeal') = (target_kind IN ('moderation_action', 'notice'))),
  CONSTRAINT notice_notifier_set CHECK (
    category IN ('csam', 'appeal') OR (notifier_name IS NOT NULL AND notifier_email IS NOT NULL)
  ),
  CONSTRAINT notice_appeal_anonymous CHECK (
    category <> 'appeal' OR (notifier_name IS NULL AND notifier_email IS NULL)
  ),
  CONSTRAINT notice_good_faith_set CHECK (
    (category = 'appeal' AND good_faith IS NULL) OR (category <> 'appeal' AND good_faith IS TRUE)
  ),
  CONSTRAINT notice_decision_kind CHECK (
    decision IS NULL
    OR (category = 'appeal' AND decision IN ('appeal_granted', 'appeal_denied'))
    OR (category <> 'appeal' AND decision IN ('action_taken', 'no_action'))
  ),
  CONSTRAINT notice_decided_pair CHECK ((decision IS NULL) = (decided_at IS NULL)),
  CONSTRAINT notice_decision_sent CHECK (decision_sent_at IS NULL OR decided_at IS NOT NULL)
);
CREATE INDEX notice_open_idx ON notice (received_at) WHERE decision IS NULL;
CREATE INDEX notice_target_idx ON notice (target_kind, target_id);
-- One appeal per decision (Art. 20 lets a decision be contested; a second appeal of the same one adds nothing).
CREATE UNIQUE INDEX notice_appeal_once ON notice (target_kind, target_id) WHERE category = 'appeal';

-- What a moderator did, and the statement of reasons (Art. 17) for the actions that restrict content or an
-- account. target_id is polymorphic (no foreign key: the target may be deleted later). affected_user_id is the
-- member the statement goes to; it is set null when the account goes (D10), as is the actor.
-- Which types go with which target, and which types need a ground, are CHECKs below. A ground is a law
-- (ground_kind 'law') or our terms (ground_kind 'terms'), ground_ref a fixed code (^[a-z_]{1,40}$). facts says
-- what was found; an automated action may leave it out. removed_text is the review text that was removed
-- (kept for the appeal and the Art. 24 transparency record), with the same rule as review.body. until is the
-- end of a temporary ban.
CREATE TABLE moderation_action (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  target_kind text NOT NULL CHECK (target_kind IN ('review', 'media', 'profile', 'user')),
  target_id uuid NOT NULL,
  affected_user_id uuid REFERENCES app_user (id) ON DELETE SET NULL,
  type text NOT NULL CHECK (type IN ('approve', 'reject', 'remove', 'restrict', 'ban', 'unban', 'restore')),
  ground_kind text CHECK (ground_kind IN ('law', 'terms')),
  ground_ref text CHECK (ground_ref ~ '^[a-z_]{1,40}$'),
  facts text CHECK (
    char_length(facts) BETWEEN 1 AND 2000
    AND facts !~ '[\u0001-\u0009\u000B-\u001F\u007F-\u009F\u2028\u2029\u202A-\u202E\u2066-\u2069]'
  ),
  removed_text text CHECK (
    char_length(removed_text) BETWEEN 1 AND 5000
    AND removed_text !~ '[\u0001-\u0009\u000B-\u001F\u007F-\u009F\u2028\u2029\u202A-\u202E\u2066-\u2069]'
  ),
  automated boolean NOT NULL DEFAULT false,
  until timestamptz,
  actor_id uuid REFERENCES app_user (id) ON DELETE SET NULL,
  notice_id uuid REFERENCES notice (id) ON DELETE SET NULL,
  sor_sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT moderation_action_type_for_target CHECK (
    (target_kind = 'review' AND type IN ('remove', 'restore'))
    OR (target_kind = 'media' AND type IN ('approve', 'reject', 'remove'))
    OR (target_kind = 'profile' AND type IN ('restrict', 'restore'))
    OR (target_kind = 'user' AND type IN ('ban', 'unban'))
  ),
  CONSTRAINT moderation_action_sor_set CHECK (
    type NOT IN ('reject', 'remove', 'restrict', 'ban')
    OR (ground_kind IS NOT NULL AND ground_ref IS NOT NULL AND (automated OR facts IS NOT NULL))
  ),
  CONSTRAINT moderation_action_no_sor CHECK (
    type IN ('reject', 'remove', 'restrict', 'ban')
    OR (ground_kind IS NULL AND ground_ref IS NULL AND facts IS NULL AND removed_text IS NULL AND until IS NULL)
  ),
  CONSTRAINT moderation_action_until_ban CHECK (until IS NULL OR type = 'ban'),
  CONSTRAINT moderation_action_removed_text CHECK (removed_text IS NULL OR (target_kind = 'review' AND type = 'remove'))
);
CREATE INDEX moderation_action_affected_idx ON moderation_action (affected_user_id, id DESC);
CREATE INDEX moderation_action_target_idx ON moderation_action (target_kind, target_id);

-- P3b left moderation_action_id a plain column on blocked_hash; now the foreign key (expand-only, A§17.5:
-- added NOT VALID, then validated, so the table is not locked for a scan on a large table).
ALTER TABLE blocked_hash ADD CONSTRAINT blocked_hash_moderation_action_fkey
  FOREIGN KEY (moderation_action_id) REFERENCES moderation_action (id) ON DELETE SET NULL NOT VALID;
ALTER TABLE blocked_hash VALIDATE CONSTRAINT blocked_hash_moderation_action_fkey;

-- A moderator hides a public profile: null is visible. The seven public objects below that expose a handle
-- (or the profile itself) test it next to status = 'active'. A restricted member's reviews and photos stay
-- (they are judged on their own), but without the handle, like a banned member's.
ALTER TABLE app_user ADD COLUMN profile_restricted_at timestamptz;

-- The seven objects, each as in its own migration but for one thing: every test of u.status = 'active' that
-- decides whether a handle or a profile shows also needs profile_restricted_at IS NULL. The tests of
-- status <> 'deleted' (and IS DISTINCT FROM 'deleted') are about whether the row exists at all: unchanged.
-- pub_review and pub_reviews_of_museum also drop a restricted author's display name (owner N1: the display
-- name is a profile's only free text, so a hidden profile shows it nowhere; a banned author's name stays).
-- CREATE OR REPLACE keeps the owner and the grants.
CREATE OR REPLACE VIEW pub_profile WITH (security_barrier) AS
SELECT
  u.handle::text AS handle,
  u.display_name,
  to_char(u.created_at AT TIME ZONE 'Europe/Amsterdam', 'YYYY-MM') AS member_since,
  COALESCE(u.settings -> 'visits_visibility' = '"public"'::jsonb, false) AS visits_public,
  COALESCE(u.settings -> 'wishlist_visibility' = '"public"'::jsonb, false) AS wishlist_public,
  COALESCE(u.settings -> 'profile_indexable' = 'true'::jsonb, false) AS indexable
FROM app_user u
WHERE u.status = 'active' AND u.profile_restricted_at IS NULL;

CREATE OR REPLACE VIEW pub_media WITH (security_barrier) AS
SELECT
  md.id, md.review_id, md.museum_id,
  CASE WHEN u.status = 'active' AND u.profile_restricted_at IS NULL THEN u.handle::text END AS author_handle,
  md.width, md.height, md.alt_text, md.public_key,
  ARRAY(SELECT v.width FROM media_variant v WHERE v.media_id = md.id AND v.format = 'avif' ORDER BY v.width) AS widths,
  md.created_at
FROM media md
JOIN review r ON r.id = md.review_id
JOIN museum m ON m.id = md.museum_id
JOIN app_user u ON u.id = md.user_id
WHERE md.state = 'approved'
  AND r.state = 'visible'
  AND NOT m.hidden
  AND u.status <> 'deleted';

CREATE OR REPLACE FUNCTION public.pub_visit_log(p_handle text)
RETURNS TABLE (museum_id uuid, visited_month text, visits bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $body$
SELECT v.museum_id,
       pg_catalog.to_char(v.visited_on, 'YYYY-MM') AS visited_month,
       pg_catalog.count(*) AS visits
  FROM public.app_user u
  JOIN public.visit v ON v.user_id = u.id
  JOIN public.museum m ON m.id = v.museum_id
 WHERE u.handle::text = $1
   AND u.status = 'active'
   AND u.profile_restricted_at IS NULL
   AND u.settings -> 'visits_visibility' = '"public"'::pg_catalog.jsonb
   AND v.created_at <= pg_catalog.now() - interval '24 hours'
   AND NOT m.hidden
 GROUP BY 1, 2
 ORDER BY 1, 2
$body$;

CREATE OR REPLACE FUNCTION public.pub_wishlist_of(p_handle text)
RETURNS TABLE (museum_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $body$
SELECT w.museum_id
  FROM public.app_user u
  JOIN public.wishlist w ON w.user_id = u.id
  JOIN public.museum m ON m.id = w.museum_id
 WHERE u.handle::text = $1
   AND u.status = 'active'
   AND u.profile_restricted_at IS NULL
   AND u.settings -> 'wishlist_visibility' = '"public"'::pg_catalog.jsonb
   AND NOT m.hidden
 ORDER BY w.created_at, w.museum_id
$body$;

CREATE OR REPLACE FUNCTION public.pub_review(p_id uuid)
RETURNS TABLE (
  id uuid, museum_id uuid, museum_slug text, museum_name text, museum_name_en text,
  author_handle text, author_display_name text, author_active boolean, former_member boolean,
  visited_on date, rating smallint,
  collection smallint, presentation smallint, kid_friendly smallint,
  accessibility smallint, facilities smallint, value_for_money smallint,
  body text, created_at timestamptz, edited_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $body$
SELECT r.id, r.museum_id, m.slug, m.name, m.name_en,
       CASE WHEN u.status = 'active' AND u.profile_restricted_at IS NULL THEN u.handle::text END,
       CASE WHEN NOT r.former_member AND u.profile_restricted_at IS NULL THEN u.display_name END,
       COALESCE(u.status = 'active' AND u.profile_restricted_at IS NULL, false),
       r.former_member,
       COALESCE(v.visited_on, r.former_visited_on),
       r.rating, r.collection, r.presentation, r.kid_friendly, r.accessibility, r.facilities, r.value_for_money,
       r.body, r.created_at, r.edited_at
  FROM public.review r
  JOIN public.museum m ON m.id = r.museum_id
  LEFT JOIN public.app_user u ON u.id = r.user_id
  LEFT JOIN public.visit v ON v.id = r.visit_id
 WHERE r.id = $1
   AND r.state = 'visible'
   AND NOT m.hidden
   AND u.status IS DISTINCT FROM 'deleted'
$body$;

CREATE OR REPLACE FUNCTION public.pub_reviews_of_museum(p_museum_id uuid, p_before uuid, p_limit integer)
RETURNS TABLE (
  id uuid, museum_id uuid, museum_slug text, museum_name text, museum_name_en text,
  author_handle text, author_display_name text, author_active boolean, former_member boolean,
  visited_on date, rating smallint,
  collection smallint, presentation smallint, kid_friendly smallint,
  accessibility smallint, facilities smallint, value_for_money smallint,
  body text, created_at timestamptz, edited_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $body$
SELECT r.id, r.museum_id, m.slug, m.name, m.name_en,
       CASE WHEN u.status = 'active' AND u.profile_restricted_at IS NULL THEN u.handle::text END,
       CASE WHEN NOT r.former_member AND u.profile_restricted_at IS NULL THEN u.display_name END,
       COALESCE(u.status = 'active' AND u.profile_restricted_at IS NULL, false),
       r.former_member,
       COALESCE(v.visited_on, r.former_visited_on),
       r.rating, r.collection, r.presentation, r.kid_friendly, r.accessibility, r.facilities, r.value_for_money,
       r.body, r.created_at, r.edited_at
  FROM public.review r
  JOIN public.museum m ON m.id = r.museum_id
  LEFT JOIN public.app_user u ON u.id = r.user_id
  LEFT JOIN public.visit v ON v.id = r.visit_id
 WHERE r.museum_id = $1
   AND ($2 IS NULL OR r.id < $2)
   AND r.state = 'visible'
   AND NOT m.hidden
   AND u.status IS DISTINCT FROM 'deleted'
 ORDER BY r.id DESC
 LIMIT least(greatest($3, 1), 51)
$body$;

CREATE OR REPLACE FUNCTION public.pub_reviews_of_user(p_handle text, p_before uuid, p_limit integer)
RETURNS TABLE (
  id uuid, museum_id uuid, museum_slug text, museum_name text, museum_name_en text,
  author_handle text, author_display_name text, author_active boolean, former_member boolean,
  visited_on date, rating smallint,
  collection smallint, presentation smallint, kid_friendly smallint,
  accessibility smallint, facilities smallint, value_for_money smallint,
  body text, created_at timestamptz, edited_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $body$
SELECT r.id, r.museum_id, m.slug, m.name, m.name_en,
       u.handle::text,
       u.display_name,
       true,
       r.former_member,
       COALESCE(v.visited_on, r.former_visited_on),
       r.rating, r.collection, r.presentation, r.kid_friendly, r.accessibility, r.facilities, r.value_for_money,
       r.body, r.created_at, r.edited_at
  FROM public.app_user u
  JOIN public.review r ON r.user_id = u.id
  JOIN public.museum m ON m.id = r.museum_id
  LEFT JOIN public.visit v ON v.id = r.visit_id
 WHERE u.handle::text = $1
   AND u.status = 'active'
   AND u.profile_restricted_at IS NULL
   AND ($2 IS NULL OR r.id < $2)
   AND r.state = 'visible'
   AND NOT m.hidden
 ORDER BY r.id DESC
 LIMIT least(greatest($3, 1), 51)
$body$;

-- The retention purge of audit_log (3 years), the only way a row of it ever goes: no login holds UPDATE or
-- DELETE on the table, and this SECURITY DEFINER function runs as its owner. No parameters, so the cutoff is
-- not the caller's to choose. Static SQL, every name schema-qualified, search_path pinned (the pub_search
-- argument). TimeZone is pinned too: interval '3 years' is calendar arithmetic that depends on the session's
-- zone, and a caller that sets its own would move the cutoff by up to a day. Returns the rows deleted.
CREATE FUNCTION public.audit_log_purge()
RETURNS bigint
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET "TimeZone" = 'UTC'
AS $body$
WITH d AS (
  DELETE FROM public.audit_log WHERE at < pg_catalog.now() - interval '3 years' RETURNING 1
)
SELECT pg_catalog.count(*) FROM d
$body$;
REVOKE EXECUTE ON FUNCTION public.audit_log_purge() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.audit_log_purge() TO mjk_worker;

-- A temporary ban ends by itself: one statement lifts every expired ban and writes one audit row per member,
-- so the lift and its record cannot part. A permanent ban (banned_until null) is never lifted here. The
-- worker holds no UPDATE on app_user, which is why this is a definer function. Returns the members lifted.
CREATE FUNCTION public.lift_expired_bans()
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $body$
WITH lifted AS (
  UPDATE public.app_user
     SET status = 'active', banned_until = NULL, ban_reason = NULL
   WHERE status = 'banned' AND banned_until IS NOT NULL AND banned_until <= pg_catalog.now()
  RETURNING id
), logged AS (
  INSERT INTO public.audit_log (actor_id, actor_kind, action, target_kind, target_id, detail)
  SELECT NULL, 'system', 'user.unban', 'user', id, '{"expired":true}'::pg_catalog.jsonb FROM lifted
  RETURNING 1
)
SELECT pg_catalog.count(*)::pg_catalog.int4 FROM logged
$body$;
REVOKE EXECUTE ON FUNCTION public.lift_expired_bans() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.lift_expired_bans() TO mjk_worker;

-- Grants (A§8: each phase grants its own tables). mjk_ssr gets none of them.
-- mjk_api: a notice is written with its eight input columns only (never id, the sent times or a decision) and
-- decided through decision and decided_at. A moderation action likewise; its sor_sent_at is the worker's.
GRANT SELECT ON notice TO mjk_api;
GRANT INSERT (target_kind, target_id, category, explanation, notifier_name, notifier_email, good_faith, locale)
  ON notice TO mjk_api;
GRANT UPDATE (decision, decided_at) ON notice TO mjk_api;
GRANT SELECT ON moderation_action TO mjk_api;
GRANT INSERT (target_kind, target_id, affected_user_id, type, ground_kind, ground_ref, facts, removed_text,
  automated, until, actor_id, notice_id) ON moderation_action TO mjk_api;
-- A moderator removes or restores a review, a ban or a restriction is set on the member, a rejected or removed
-- photo's hash is blocked, and the moderator reads what a review said before an edit.
GRANT UPDATE (state) ON review TO mjk_api;
GRANT SELECT ON review_revision TO mjk_api;
GRANT INSERT ON blocked_hash TO mjk_api;
GRANT UPDATE (profile_restricted_at) ON app_user TO mjk_api;
-- mjk_worker: the notice mails read no explanation and no notifier name; the statement mails read no
-- removed_text and no actor.
GRANT SELECT (id, target_kind, target_id, category, notifier_email, locale, received_at, ack_sent_at, decision,
  decided_at, decision_sent_at) ON notice TO mjk_worker;
GRANT UPDATE (ack_sent_at, decision_sent_at) ON notice TO mjk_worker;
GRANT SELECT (id, target_kind, target_id, affected_user_id, type, ground_kind, ground_ref, facts, automated,
  until, notice_id, sor_sent_at, created_at) ON moderation_action TO mjk_worker;
GRANT UPDATE (sor_sent_at) ON moderation_action TO mjk_worker;
-- audit_log: the logins write the six columns they mean to, never at (the clock is the database's) and never
-- more. Neither can UPDATE or DELETE; the purge above is the only way a row goes.
REVOKE INSERT ON audit_log FROM mjk_api, mjk_worker;
GRANT INSERT (actor_id, actor_kind, action, target_kind, target_id, detail) ON audit_log TO mjk_api, mjk_worker;

-- migrate:down
-- The seven objects first (they read the column), then the rest in dependency order.
CREATE OR REPLACE VIEW pub_profile WITH (security_barrier) AS
SELECT
  u.handle::text AS handle,
  u.display_name,
  to_char(u.created_at AT TIME ZONE 'Europe/Amsterdam', 'YYYY-MM') AS member_since,
  COALESCE(u.settings -> 'visits_visibility' = '"public"'::jsonb, false) AS visits_public,
  COALESCE(u.settings -> 'wishlist_visibility' = '"public"'::jsonb, false) AS wishlist_public,
  COALESCE(u.settings -> 'profile_indexable' = 'true'::jsonb, false) AS indexable
FROM app_user u
WHERE u.status = 'active';

CREATE OR REPLACE VIEW pub_media WITH (security_barrier) AS
SELECT
  md.id, md.review_id, md.museum_id,
  CASE WHEN u.status = 'active' THEN u.handle::text END AS author_handle,
  md.width, md.height, md.alt_text, md.public_key,
  ARRAY(SELECT v.width FROM media_variant v WHERE v.media_id = md.id AND v.format = 'avif' ORDER BY v.width) AS widths,
  md.created_at
FROM media md
JOIN review r ON r.id = md.review_id
JOIN museum m ON m.id = md.museum_id
JOIN app_user u ON u.id = md.user_id
WHERE md.state = 'approved'
  AND r.state = 'visible'
  AND NOT m.hidden
  AND u.status <> 'deleted';

CREATE OR REPLACE FUNCTION public.pub_visit_log(p_handle text)
RETURNS TABLE (museum_id uuid, visited_month text, visits bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $body$
SELECT v.museum_id,
       pg_catalog.to_char(v.visited_on, 'YYYY-MM') AS visited_month,
       pg_catalog.count(*) AS visits
  FROM public.app_user u
  JOIN public.visit v ON v.user_id = u.id
  JOIN public.museum m ON m.id = v.museum_id
 WHERE u.handle::text = $1
   AND u.status = 'active'
   AND u.settings -> 'visits_visibility' = '"public"'::pg_catalog.jsonb
   AND v.created_at <= pg_catalog.now() - interval '24 hours'
   AND NOT m.hidden
 GROUP BY 1, 2
 ORDER BY 1, 2
$body$;

CREATE OR REPLACE FUNCTION public.pub_wishlist_of(p_handle text)
RETURNS TABLE (museum_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $body$
SELECT w.museum_id
  FROM public.app_user u
  JOIN public.wishlist w ON w.user_id = u.id
  JOIN public.museum m ON m.id = w.museum_id
 WHERE u.handle::text = $1
   AND u.status = 'active'
   AND u.settings -> 'wishlist_visibility' = '"public"'::pg_catalog.jsonb
   AND NOT m.hidden
 ORDER BY w.created_at, w.museum_id
$body$;

CREATE OR REPLACE FUNCTION public.pub_review(p_id uuid)
RETURNS TABLE (
  id uuid, museum_id uuid, museum_slug text, museum_name text, museum_name_en text,
  author_handle text, author_display_name text, author_active boolean, former_member boolean,
  visited_on date, rating smallint,
  collection smallint, presentation smallint, kid_friendly smallint,
  accessibility smallint, facilities smallint, value_for_money smallint,
  body text, created_at timestamptz, edited_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $body$
SELECT r.id, r.museum_id, m.slug, m.name, m.name_en,
       CASE WHEN u.status = 'active' THEN u.handle::text END,
       CASE WHEN NOT r.former_member THEN u.display_name END,
       COALESCE(u.status = 'active', false),
       r.former_member,
       COALESCE(v.visited_on, r.former_visited_on),
       r.rating, r.collection, r.presentation, r.kid_friendly, r.accessibility, r.facilities, r.value_for_money,
       r.body, r.created_at, r.edited_at
  FROM public.review r
  JOIN public.museum m ON m.id = r.museum_id
  LEFT JOIN public.app_user u ON u.id = r.user_id
  LEFT JOIN public.visit v ON v.id = r.visit_id
 WHERE r.id = $1
   AND r.state = 'visible'
   AND NOT m.hidden
   AND u.status IS DISTINCT FROM 'deleted'
$body$;

CREATE OR REPLACE FUNCTION public.pub_reviews_of_museum(p_museum_id uuid, p_before uuid, p_limit integer)
RETURNS TABLE (
  id uuid, museum_id uuid, museum_slug text, museum_name text, museum_name_en text,
  author_handle text, author_display_name text, author_active boolean, former_member boolean,
  visited_on date, rating smallint,
  collection smallint, presentation smallint, kid_friendly smallint,
  accessibility smallint, facilities smallint, value_for_money smallint,
  body text, created_at timestamptz, edited_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $body$
SELECT r.id, r.museum_id, m.slug, m.name, m.name_en,
       CASE WHEN u.status = 'active' THEN u.handle::text END,
       CASE WHEN NOT r.former_member THEN u.display_name END,
       COALESCE(u.status = 'active', false),
       r.former_member,
       COALESCE(v.visited_on, r.former_visited_on),
       r.rating, r.collection, r.presentation, r.kid_friendly, r.accessibility, r.facilities, r.value_for_money,
       r.body, r.created_at, r.edited_at
  FROM public.review r
  JOIN public.museum m ON m.id = r.museum_id
  LEFT JOIN public.app_user u ON u.id = r.user_id
  LEFT JOIN public.visit v ON v.id = r.visit_id
 WHERE r.museum_id = $1
   AND ($2 IS NULL OR r.id < $2)
   AND r.state = 'visible'
   AND NOT m.hidden
   AND u.status IS DISTINCT FROM 'deleted'
 ORDER BY r.id DESC
 LIMIT least(greatest($3, 1), 51)
$body$;

CREATE OR REPLACE FUNCTION public.pub_reviews_of_user(p_handle text, p_before uuid, p_limit integer)
RETURNS TABLE (
  id uuid, museum_id uuid, museum_slug text, museum_name text, museum_name_en text,
  author_handle text, author_display_name text, author_active boolean, former_member boolean,
  visited_on date, rating smallint,
  collection smallint, presentation smallint, kid_friendly smallint,
  accessibility smallint, facilities smallint, value_for_money smallint,
  body text, created_at timestamptz, edited_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $body$
SELECT r.id, r.museum_id, m.slug, m.name, m.name_en,
       u.handle::text,
       u.display_name,
       true,
       r.former_member,
       COALESCE(v.visited_on, r.former_visited_on),
       r.rating, r.collection, r.presentation, r.kid_friendly, r.accessibility, r.facilities, r.value_for_money,
       r.body, r.created_at, r.edited_at
  FROM public.app_user u
  JOIN public.review r ON r.user_id = u.id
  JOIN public.museum m ON m.id = r.museum_id
  LEFT JOIN public.visit v ON v.id = r.visit_id
 WHERE u.handle::text = $1
   AND u.status = 'active'
   AND ($2 IS NULL OR r.id < $2)
   AND r.state = 'visible'
   AND NOT m.hidden
 ORDER BY r.id DESC
 LIMIT least(greatest($3, 1), 51)
$body$;

REVOKE INSERT (actor_id, actor_kind, action, target_kind, target_id, detail) ON audit_log FROM mjk_api, mjk_worker;
GRANT INSERT ON audit_log TO mjk_api, mjk_worker;
REVOKE UPDATE (profile_restricted_at) ON app_user FROM mjk_api;
REVOKE INSERT ON blocked_hash FROM mjk_api;
REVOKE SELECT ON review_revision FROM mjk_api;
REVOKE UPDATE (state) ON review FROM mjk_api;
ALTER TABLE blocked_hash DROP CONSTRAINT blocked_hash_moderation_action_fkey;
DROP FUNCTION public.lift_expired_bans();
DROP FUNCTION public.audit_log_purge();
ALTER TABLE app_user DROP COLUMN profile_restricted_at;
DROP TABLE moderation_action;
DROP TABLE notice;
