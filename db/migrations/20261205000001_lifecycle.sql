-- migrate:up
-- P3d (A§13.2, A§13.5): account deletion, the retention purges and the export's extra sources.
-- A deleted account's handle stays reserved for 6 months. Nobody INSERTs the table directly: a SECURITY DEFINER
-- function owned by mjk_migrator will (a later migration). mjk_ssr gets nothing.
CREATE TABLE handle_reservation (
  -- ::text on purpose: ~ on citext is case-insensitive and would accept 'ABC'.
  handle citext PRIMARY KEY CHECK (handle::text ~ '^[a-z0-9_]{3,30}$'),
  until timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON handle_reservation TO mjk_api;
GRANT SELECT, DELETE ON handle_reservation TO mjk_worker;

-- The api sets all three in one UPDATE when a member asks to be deleted.
ALTER TABLE app_user
  ADD COLUMN deletion_choice text CHECK (deletion_choice IN ('all', 'keep')),
  ADD COLUMN deleted_at timestamptz,
  ADD CONSTRAINT app_user_deletion_state CHECK (
    (status = 'deleted') = (deletion_choice IS NOT NULL AND deleted_at IS NOT NULL)
  );
GRANT UPDATE (terms_version, terms_accepted_at, deletion_choice, deleted_at) ON app_user TO mjk_api;

-- mjk_worker, retention purges: rows past their time go, or lose their reporter.
GRANT DELETE ON notice, moderation_action TO mjk_worker;
GRANT UPDATE (reporter_id, note) ON museum_change TO mjk_worker;
GRANT SELECT (deletion_choice, deleted_at) ON app_user TO mjk_worker;

-- mjk_worker, the data export (columns it holds already, `app_user.trusted_at` from P3b among them, are skipped,
-- so the down section never revokes an earlier phase's grant; never removed_text, detail, password_hash or
-- webauthn_user_id).
GRANT SELECT (explanation, notifier_name, good_faith) ON notice TO mjk_worker;
GRANT SELECT (actor_id) ON moderation_action TO mjk_worker;
GRANT SELECT (id, at, action, actor_kind, actor_id, target_kind, target_id) ON audit_log TO mjk_worker;
GRANT SELECT (role, trust_hold_at, profile_restricted_at, banned_until, ban_reason, invite_id)
  ON app_user TO mjk_worker;
GRANT SELECT (created_by, created_at) ON invite TO mjk_worker;
GRANT SELECT (changed_at, changed_by) ON posting TO mjk_worker;
-- museum_change and mk_list_version: mjk_worker holds table-level SELECT since P1a.

-- migrate:down
REVOKE SELECT (changed_at, changed_by) ON posting FROM mjk_worker;
REVOKE SELECT (created_by, created_at) ON invite FROM mjk_worker;
REVOKE SELECT (role, trust_hold_at, profile_restricted_at, banned_until, ban_reason, invite_id)
  ON app_user FROM mjk_worker;
REVOKE SELECT (id, at, action, actor_kind, actor_id, target_kind, target_id) ON audit_log FROM mjk_worker;
REVOKE SELECT (actor_id) ON moderation_action FROM mjk_worker;
REVOKE SELECT (explanation, notifier_name, good_faith) ON notice FROM mjk_worker;
REVOKE SELECT (deletion_choice, deleted_at) ON app_user FROM mjk_worker;
REVOKE UPDATE (reporter_id, note) ON museum_change FROM mjk_worker;
REVOKE DELETE ON notice, moderation_action FROM mjk_worker;
REVOKE UPDATE (terms_version, terms_accepted_at, deletion_choice, deleted_at) ON app_user FROM mjk_api;
ALTER TABLE app_user
  DROP CONSTRAINT app_user_deletion_state,
  DROP COLUMN deleted_at,
  DROP COLUMN deletion_choice;
DROP TABLE handle_reservation;
