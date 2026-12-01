-- migrate:up
-- P3d (A§13.5, D10): the database part of an account deletion. The worker's `account_delete` job first deletes
-- every photo of the member (R2 keys, quarantine, originals and the rows: media.user_id is RESTRICT), then calls
-- this function in one transaction with its mails and the recompute. The worker holds no DELETE on app_user,
-- visit, review or passkey and no UPDATE on review: this SECURITY DEFINER function is its only way, and it acts
-- only on an account the api (or the admin CLI) already turned `deleted` together with the member's choice, so
-- a compromised worker cannot delete an active account or pick the choice. Static SQL, every name
-- schema-qualified, search_path and TimeZone pinned (the audit_log_purge pattern). citext's operators live in
-- `public`, outside that path, so emails are compared as lower-cased text.
CREATE FUNCTION public.delete_account(p_user uuid)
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
  -- Every job that names the member (mails with a sealed address, exports), in any state, but the deletion's own.
  DELETE FROM public.job j
   WHERE j.kind <> 'account_delete' AND pg_catalog.strpos(j.payload::text, p_user::text) > 0;
  -- The rest cascades (sessions, passkeys, visits, wishlist, imports, exports, reviews under "delete everything")
  -- or is set to null (content_ip_log, notices' and actions' member columns, the actor and reporter columns).
  DELETE FROM public.app_user u WHERE u.id = p_user;
  INSERT INTO public.handle_reservation (handle, until)
  VALUES (v_handle, pg_catalog.now() + interval '6 months')
  ON CONFLICT (handle) DO UPDATE SET until = EXCLUDED.until;
END
$body$;
REVOKE EXECUTE ON FUNCTION public.delete_account(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_account(uuid) TO mjk_worker;

-- migrate:down
DROP FUNCTION public.delete_account(uuid);
