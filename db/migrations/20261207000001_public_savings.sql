-- migrate:up
-- P3h (issue #68): a member may show their net saving with the card on the public profile, off by default
-- (A§10). The flag is a column, not a key of `app_user.settings`: that jsonb is parsed strictly, so an older image
-- (a rollback never runs `down`) would read every member's settings as the defaults if it held a new key.

ALTER TABLE app_user ADD COLUMN savings_public boolean NOT NULL DEFAULT false;

-- PATCH /me writes it; the export reads it.
GRANT UPDATE (savings_public) ON app_user TO mjk_api;
GRANT SELECT (savings_public) ON app_user TO mjk_worker;

-- The card's price per year and card type: the SQL twin of CARD_PRICE_CENTS
-- (apps/server/src/passport/card-price.ts), pinned to it by public-savings.int.test.ts. NULL for a year without a
-- known price. A price change is a new migration. No login may call it: pub_savings_of (its owner) does, so the
-- ssr learns the net figure only, never the card price and so never the card type.
CREATE FUNCTION public.mjk_card_price_cents(p_year integer, p_card text)
RETURNS integer
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
RETURN CASE
  WHEN p_year = 2026 AND p_card = 'adult' THEN 7500
  WHEN p_year = 2026 AND p_card = 'under_19' THEN 3900
END;

REVOKE ALL ON FUNCTION public.mjk_card_price_cents(integer, text) FROM PUBLIC;

-- The public net saving per year (owner Q1): only for an active, unrestricted member who turned it on, only the
-- years whose net is above zero (a negative net would show the card price, and so the card type), never the gross,
-- a price or a museum; and only while the member's visit log is public too: the figure moves with every public
-- price, status or date change of a museum, so with a private log its changes over time would tell which museums
-- were visited. The rules are savingsOf's (apps/server/src/passport/savings.ts), on the visits the public log shows
-- (logged at least 24 hours ago, P2c; a visible museum):
--  - a dated visit counts when its museum is `participating` or `left` and the visit lies in [mk_since, mk_until]
--    (a null end is open), its adult price is known and was verified within 18 months of today, both dates in
--    Europe/Amsterdam (Q8);
--  - net = the counted prices minus the year's card price for the member's card type; a year without a card price
--    has no net and is left out.
-- A SECURITY DEFINER function like pub_visit_log, so the plan of a call shows nothing about hidden rows (A§8).
-- TimeZone is pinned too: no session setting may move a day.
CREATE FUNCTION public.pub_savings_of(p_handle text)
RETURNS TABLE (year integer, net_cents integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET "TimeZone" = 'UTC'
AS $body$
WITH member AS (
  SELECT u.id,
         CASE WHEN u.settings -> 'card_type' = '"under_19"'::pg_catalog.jsonb THEN 'under_19' ELSE 'adult' END AS card
    FROM public.app_user u
   WHERE u.handle::text = $1
     AND u.status = 'active'
     AND u.profile_restricted_at IS NULL
     AND u.savings_public
     AND u.settings -> 'visits_visibility' = '"public"'::pg_catalog.jsonb
),
per_year AS (
  SELECT pg_catalog.date_part('year', v.visited_on)::integer AS year,
         mb.card,
         COALESCE(pg_catalog.sum(m.admission_adult_cents) FILTER (
           WHERE m.museumkaart_status IN ('participating', 'left')
             AND (m.mk_since IS NULL OR m.mk_since <= v.visited_on)
             AND (m.mk_until IS NULL OR v.visited_on <= m.mk_until)
             AND m.admission_adult_cents IS NOT NULL
             AND (m.price_verified_at AT TIME ZONE 'Europe/Amsterdam')::date
                 >= ((pg_catalog.now() AT TIME ZONE 'Europe/Amsterdam')::date - interval '18 months')::date
         ), 0)::integer AS saved
    FROM member mb
    JOIN public.visit v ON v.user_id = mb.id
    JOIN public.museum m ON m.id = v.museum_id
   WHERE v.visited_on IS NOT NULL
     AND v.created_at <= pg_catalog.now() - interval '24 hours'
     AND NOT m.hidden
   GROUP BY 1, 2
)
SELECT p.year, p.saved - public.mjk_card_price_cents(p.year, p.card) AS net_cents
  FROM per_year p
 WHERE p.saved - public.mjk_card_price_cents(p.year, p.card) > 0
 ORDER BY p.year DESC
$body$;

REVOKE ALL ON FUNCTION public.pub_savings_of(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pub_savings_of(text) TO mjk_api, mjk_ssr;

-- The profile carries the flag only, like visits_public; the figure comes from pub_savings_of.
-- CREATE OR REPLACE keeps the grants and may only append a column; the barrier is repeated (P3f).
CREATE OR REPLACE VIEW pub_profile WITH (security_barrier) AS
SELECT
  u.handle::text AS handle,
  u.display_name,
  to_char(u.created_at AT TIME ZONE 'Europe/Amsterdam', 'YYYY-MM') AS member_since,
  COALESCE(u.settings -> 'visits_visibility' = '"public"'::jsonb, false) AS visits_public,
  COALESCE(u.settings -> 'wishlist_visibility' = '"public"'::jsonb, false) AS wishlist_public,
  COALESCE(u.settings -> 'profile_indexable' = 'true'::jsonb, false) AS indexable,
  u.savings_public
FROM app_user u
WHERE u.status = 'active' AND u.profile_restricted_at IS NULL;

-- migrate:down
DROP FUNCTION public.pub_savings_of(text);
DROP FUNCTION public.mjk_card_price_cents(integer, text);

-- A view cannot drop a column in place: recreate P3c's definition (20261201000001_moderation.sql) and its grants.
DROP VIEW pub_profile;
CREATE VIEW pub_profile WITH (security_barrier) AS
SELECT
  u.handle::text AS handle,
  u.display_name,
  to_char(u.created_at AT TIME ZONE 'Europe/Amsterdam', 'YYYY-MM') AS member_since,
  COALESCE(u.settings -> 'visits_visibility' = '"public"'::jsonb, false) AS visits_public,
  COALESCE(u.settings -> 'wishlist_visibility' = '"public"'::jsonb, false) AS wishlist_public,
  COALESCE(u.settings -> 'profile_indexable' = 'true'::jsonb, false) AS indexable
FROM app_user u
WHERE u.status = 'active' AND u.profile_restricted_at IS NULL;
GRANT SELECT ON pub_profile TO mjk_api, mjk_ssr;

REVOKE SELECT (savings_public) ON app_user FROM mjk_worker;
REVOKE UPDATE (savings_public) ON app_user FROM mjk_api;
ALTER TABLE app_user DROP COLUMN savings_public;
