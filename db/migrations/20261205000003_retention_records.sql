-- migrate:up
-- P3d review (security M1 and L5, code M1, security L4). The worker loses its table-level powers over the DSA
-- records: one parameterless SECURITY DEFINER function, owned by mjk_migrator, purges them with static cutoffs (the
-- audit_log_purge pattern), so a compromised worker can neither empty `notice` or `moderation_action`, nor free a
-- deleted member's handle early, nor null a recent change report's reporter. Every interval below is
-- RETENTION's (packages/contracts/src/retention.ts; apps/server/test/worker/purge.int.test.ts pins each literal).
--   notice: 3 years after it was received (notices_actions).
--   moderation_action: 3 years after it was taken (notices_actions), except the record of a sanction still in force
--     (security L5): the latest ban of a member who is still banned, the latest restriction of a profile that is
--     still restricted. Once the sanction ends, the next run deletes an action that is past its 3 years.
--   museum_change: the reporter and the note after 3 years (museum_change_reporter).
--   handle_reservation: at its own `until` (delete_account() wrote RETENTION.reserved_handles into it).
-- Returns the four counts; the purge logs counts only.
CREATE FUNCTION public.retention_purge_records(
  OUT notices bigint,
  OUT actions bigint,
  OUT change_reporters bigint,
  OUT handles bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET "TimeZone" = 'UTC'
AS $body$
BEGIN
  DELETE FROM public.notice n WHERE n.received_at < pg_catalog.now() - interval '3 years';
  GET DIAGNOSTICS notices = ROW_COUNT;

  DELETE FROM public.moderation_action a
   WHERE a.created_at < pg_catalog.now() - interval '3 years'
     AND NOT (
       a.type = 'ban' AND a.target_kind = 'user'
       AND EXISTS (SELECT 1 FROM public.app_user u WHERE u.id = a.target_id AND u.status = 'banned')
       AND NOT EXISTS (SELECT 1 FROM public.moderation_action b
                        WHERE b.target_kind = 'user' AND b.target_id = a.target_id
                          AND b.type IN ('ban', 'unban') AND b.created_at > a.created_at)
     )
     AND NOT (
       a.type = 'restrict' AND a.target_kind = 'profile'
       AND EXISTS (SELECT 1 FROM public.app_user u WHERE u.id = a.target_id AND u.profile_restricted_at IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM public.moderation_action b
                        WHERE b.target_kind = 'profile' AND b.target_id = a.target_id
                          AND b.type IN ('restrict', 'restore') AND b.created_at > a.created_at)
     );
  GET DIAGNOSTICS actions = ROW_COUNT;

  UPDATE public.museum_change c SET reporter_id = NULL, note = NULL
   WHERE c.created_at < pg_catalog.now() - interval '3 years'
     AND (c.reporter_id IS NOT NULL OR c.note IS NOT NULL);
  GET DIAGNOSTICS change_reporters = ROW_COUNT;

  DELETE FROM public.handle_reservation h WHERE h.until < pg_catalog.now();
  GET DIAGNOSTICS handles = ROW_COUNT;
END
$body$;
REVOKE EXECUTE ON FUNCTION public.retention_purge_records() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.retention_purge_records() TO mjk_worker;

REVOKE DELETE ON notice, moderation_action, handle_reservation FROM mjk_worker;
REVOKE UPDATE (reporter_id, note) ON museum_change FROM mjk_worker;

-- delete_account(): the job sweep deletes every job that names the member, but two (code M1, security L4):
--   terms_announce: its cursor ({after: <member id>}) is an id, not a mail; deleting it would end the
--     announcement for every member after the cursor. A cursor past a deleted id names nobody.
--   the `account_delete` row that is running: the job's own (the worker deletes it when the job resolves).
-- A failed or queued duplicate `account_delete` of the member goes with the rest. Otherwise unchanged.
CREATE OR REPLACE FUNCTION public.delete_account(p_user uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET "TimeZone" = 'UTC'
AS $body$
DECLARE
  v_handle text;
  v_email text;
  v_choice text;
BEGIN
  SELECT u.handle::text, u.email::text, u.deletion_choice
    INTO v_handle, v_email, v_choice
    FROM public.app_user u
   WHERE u.id = p_user AND u.status = 'deleted'
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'account_not_deleted' USING ERRCODE = 'P0002';
  END IF;
  -- The job deletes the photos first (their files and keys live outside the database); a photo uploaded
  -- since then makes the job retry, which deletes it too.
  IF EXISTS (SELECT 1 FROM public.media m WHERE m.user_id = p_user) THEN
    RAISE EXCEPTION 'account_media_left' USING ERRCODE = 'P0001';
  END IF;

  -- "Keep reviews": the visible reviews stay as "voormalig lid" (the cited visit's date copied before the visit
  -- goes); a removed one goes (moderation_action.removed_text holds its text for the record); revisions go.
  IF v_choice = 'keep' THEN
    DELETE FROM public.review r WHERE r.user_id = p_user AND r.state <> 'visible';
    DELETE FROM public.review_revision q USING public.review r WHERE q.review_id = r.id AND r.user_id = p_user;
    UPDATE public.review r
       SET former_visited_on = v.visited_on, former_member = true, visit_id = NULL, user_id = NULL
      FROM public.visit v
     WHERE r.user_id = p_user AND v.id = r.visit_id;
  END IF;

  -- A change report's free text goes with its reporter (the FK only nulls reporter_id, A§13.2).
  UPDATE public.museum_change c SET note = NULL WHERE c.reporter_id = p_user AND c.note IS NOT NULL;
  DELETE FROM public.email_code e
   WHERE pg_catalog.lower(e.email::text) = pg_catalog.lower(v_email)
      OR e.pending ->> 'user_id' = p_user::text;
  -- Every job that names the member (mails with a sealed address, exports, earlier or duplicate deletions), in any
  -- state, but the announcement's cursor and the deletion that is running now.
  DELETE FROM public.job j
   WHERE pg_catalog.strpos(j.payload::text, p_user::text) > 0
     AND j.kind <> 'terms_announce'
     AND NOT (j.kind = 'account_delete' AND j.state = 'running');
  -- The rest cascades (sessions, passkeys, visits, wishlist, imports, exports, reviews under "delete everything")
  -- or is set to null (content_ip_log, notices' and actions' member columns, the actor and reporter columns).
  DELETE FROM public.app_user u WHERE u.id = p_user;
  INSERT INTO public.handle_reservation (handle, until)
  VALUES (v_handle, pg_catalog.now() + interval '6 months')
  ON CONFLICT (handle) DO UPDATE SET until = EXCLUDED.until;
END
$body$;

-- migrate:down
CREATE OR REPLACE FUNCTION public.delete_account(p_user uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET "TimeZone" = 'UTC'
AS $body$
DECLARE
  v_handle text;
  v_email text;
  v_choice text;
BEGIN
  SELECT u.handle::text, u.email::text, u.deletion_choice
    INTO v_handle, v_email, v_choice
    FROM public.app_user u
   WHERE u.id = p_user AND u.status = 'deleted'
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'account_not_deleted' USING ERRCODE = 'P0002';
  END IF;
  IF EXISTS (SELECT 1 FROM public.media m WHERE m.user_id = p_user) THEN
    RAISE EXCEPTION 'account_media_left' USING ERRCODE = 'P0001';
  END IF;
  IF v_choice = 'keep' THEN
    DELETE FROM public.review r WHERE r.user_id = p_user AND r.state <> 'visible';
    DELETE FROM public.review_revision q USING public.review r WHERE q.review_id = r.id AND r.user_id = p_user;
    UPDATE public.review r
       SET former_visited_on = v.visited_on, former_member = true, visit_id = NULL, user_id = NULL
      FROM public.visit v
     WHERE r.user_id = p_user AND v.id = r.visit_id;
  END IF;
  UPDATE public.museum_change c SET note = NULL WHERE c.reporter_id = p_user AND c.note IS NOT NULL;
  DELETE FROM public.email_code e
   WHERE pg_catalog.lower(e.email::text) = pg_catalog.lower(v_email)
      OR e.pending ->> 'user_id' = p_user::text;
  DELETE FROM public.job j
   WHERE j.kind <> 'account_delete' AND pg_catalog.strpos(j.payload::text, p_user::text) > 0;
  DELETE FROM public.app_user u WHERE u.id = p_user;
  INSERT INTO public.handle_reservation (handle, until)
  VALUES (v_handle, pg_catalog.now() + interval '6 months')
  ON CONFLICT (handle) DO UPDATE SET until = EXCLUDED.until;
END
$body$;
GRANT UPDATE (reporter_id, note) ON museum_change TO mjk_worker;
GRANT DELETE ON notice, moderation_action, handle_reservation TO mjk_worker;
DROP FUNCTION public.retention_purge_records();
