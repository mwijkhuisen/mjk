-- migrate:up
-- P3j (issue #70): the home page's recent reviews (A§8, A§14 `GET /reviews/recent`). The three newest visible
-- reviews of active, unrestricted members on a visible museum, each at least 24 hours past its writing or its last
-- edit (owner Q1, Q2b; an edit leaves the list for a day, P3j security review L1): a strict
-- subset of what pub_reviews_of_museum shows, never a banned, suspended, restricted or "voormalig lid" author. No
-- parameters, so the caller chooses nothing; the same 20 columns in the same order as pub_reviews_of_museum, so the
-- api maps both alike. SECURITY DEFINER like every pub_* function: mjk_ssr reads the result only, and the planner
-- never sees inside it (EXPLAIN shows one Function Scan).
-- ponytail: walks review_pkey backwards and filters; fine at beta size, a partial index if it ever shows up.
CREATE FUNCTION public.pub_recent_reviews()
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
       u.handle::text, u.display_name, true, r.former_member,
       COALESCE(v.visited_on, r.former_visited_on),
       r.rating, r.collection, r.presentation, r.kid_friendly, r.accessibility, r.facilities, r.value_for_money,
       r.body, r.created_at, r.edited_at
  FROM public.review r
  JOIN public.museum m ON m.id = r.museum_id
  JOIN public.app_user u ON u.id = r.user_id
  LEFT JOIN public.visit v ON v.id = r.visit_id
 WHERE r.state = 'visible'
   AND NOT m.hidden
   AND u.status = 'active'
   AND u.profile_restricted_at IS NULL
   AND COALESCE(r.edited_at, r.created_at) <= pg_catalog.now() - interval '24 hours'
 ORDER BY r.id DESC
 LIMIT 3
$body$;

REVOKE EXECUTE ON FUNCTION public.pub_recent_reviews() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pub_recent_reviews() TO mjk_api, mjk_ssr;

-- migrate:down
DROP FUNCTION public.pub_recent_reviews();
