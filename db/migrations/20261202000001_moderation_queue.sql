-- migrate:up
-- P3c PR 2 (A§8, A§13.1, A§14; owner Q2, Q3, Q11): the photo queue, the trust rule and the posting pause. Nobody
-- gets TRUNCATE, REFERENCES or TRIGGER. mjk_ssr and mjk_worker get no new table or column grant: the worker
-- reaches app_user only through the definer function below.

-- The posting pause (Q11): one row, written by admins through the api and read per content-creating request
-- (no cache). id is a boolean fixed at true, so a second row cannot exist; nobody holds INSERT or DELETE, so
-- the row that is inserted here is the only one there will ever be. changed_by is set null when the account
-- goes (D10), like every actor column.
CREATE TABLE posting (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'paused')),
  changed_at timestamptz,
  changed_by uuid REFERENCES app_user (id) ON DELETE SET NULL
);
INSERT INTO posting DEFAULT VALUES;

-- A moderator revokes trust, or a sanction (a ban, a law removal or rejection) ends it: trust_hold_at says so.
-- While it is set the automatic rule never promotes (Q3: nothing re-promotes after a revoke or a sanction); a
-- moderator who sets trust by hand clears it. Null is no hold.
ALTER TABLE app_user ADD COLUMN trust_hold_at timestamptz;

-- The trust rule, checked on a photo's approval (for its owner) and daily (for every member): a member who
-- is active, not held, not yet trusted, 14 days old and has 3 approved photos becomes trusted, and the
-- promotion is audited as the system's. The 3 and the 14 days are A§13.1's [U] values, settled as built.
-- Photos that are pending_review, rejected or removed do not count. p_user limits the run to one member
-- (null: every member). The worker holds no UPDATE on app_user, which is why this is a definer function; it
-- runs as its owner. Static SQL, every name schema-qualified, search_path pinned, and TimeZone too, as for
-- audit_log_purge(): interval '14 days' is calendar arithmetic that a caller's zone would move. Returns the
-- members promoted.
CREATE FUNCTION public.promote_trusted_members(p_user uuid)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET "TimeZone" = 'UTC'
AS $body$
WITH promoted AS (
  UPDATE public.app_user u
     SET trusted_at = pg_catalog.now()
   WHERE ($1 IS NULL OR u.id = $1)
     AND u.status = 'active'
     AND u.trusted_at IS NULL
     AND u.trust_hold_at IS NULL
     AND u.created_at <= pg_catalog.now() - interval '14 days'
     AND 3 <= (SELECT pg_catalog.count(*) FROM public.media md WHERE md.user_id = u.id AND md.state = 'approved')
  RETURNING u.id
), logged AS (
  INSERT INTO public.audit_log (actor_id, actor_kind, action, target_kind, target_id, detail)
  SELECT NULL, 'system', 'user.trust', 'user', id, '{"automatic":true}'::pg_catalog.jsonb FROM promoted
  RETURNING 1
)
SELECT pg_catalog.count(*)::pg_catalog.int4 FROM logged
$body$;
REVOKE EXECUTE ON FUNCTION public.promote_trusted_members(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.promote_trusted_members(uuid) TO mjk_worker;

-- Grants (A§8: each phase grants its own tables). All mjk_api: the admin routes.
-- posting: read, and change the state with its two stamps; never INSERT or DELETE.
GRANT SELECT ON posting TO mjk_api;
GRANT UPDATE (state, changed_at, changed_by) ON posting TO mjk_api;
-- A moderator sets or clears the hold with trust, and a ban or a law removal sets it.
GRANT UPDATE (trust_hold_at) ON app_user TO mjk_api;
-- A moderator's approval names its moderator (the worker's publish sets decided_at as today).
GRANT UPDATE (decided_by) ON media TO mjk_api;
-- Revoking an invite ends it now (expires_at = now()); nothing is deleted.
GRANT UPDATE (expires_at) ON invite TO mjk_api;

-- migrate:down
REVOKE UPDATE (expires_at) ON invite FROM mjk_api;
REVOKE UPDATE (decided_by) ON media FROM mjk_api;
REVOKE UPDATE (trust_hold_at) ON app_user FROM mjk_api;
DROP FUNCTION public.promote_trusted_members(uuid);
ALTER TABLE app_user DROP COLUMN trust_hold_at;
DROP TABLE posting;
