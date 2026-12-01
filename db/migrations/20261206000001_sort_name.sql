-- migrate:up
-- P3f (A§14, owner Q1): the sort key ignores a leading article, so "De Lakenhal" sorts under L, "Het
-- Scheepvaartmuseum" under S and "'t Kiekhuus" under K. One function holds the rule; the view and the
-- keyset index both call it, so the planner still matches `sort_name` to museum_sort_idx. Like
-- mjk_unaccent it is a BEGIN ATOMIC body, which PostgreSQL never inlines, so the index expression is the
-- call itself. Never redefine this function in place: the index depends on it (a change is a new function,
-- a new view column expression and a rebuilt index in one migration).
--
-- The article goes only when a space and more text follow ("Het" alone stays). Both the ASCII apostrophe
-- and U+2019 are matched, whatever unaccent does with the latter.

CREATE FUNCTION public.mjk_sort_name(text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE COST 250
BEGIN ATOMIC
  SELECT regexp_replace(lower(public.mjk_unaccent($1)), '^(?:de|het|''t|’t)\s+(?=\S)', '');
END;

-- CREATE OR REPLACE VIEW replaces the view's options with the ones it names: without WITH
-- (security_barrier) the barrier of A§8 would be gone. The column list is P1b's, unchanged but for
-- sort_name's expression.
CREATE OR REPLACE VIEW pub_museum WITH (security_barrier) AS
SELECT
  m.id,
  m.slug,
  m.name,
  m.name_en,
  m.description_nl,
  m.description_en,
  m.street,
  m.house_number,
  m.postcode,
  m.place,
  m.municipality_code,
  mu.name AS municipality_name,
  mu.province_code,
  m.lat,
  m.lon,
  m.website,
  m.museumnl_url,
  m.registered,
  m.categories,
  m.museumkaart_status,
  m.mk_since,
  m.mk_until,
  m.mk_last_verified_at,
  m.admission_adult_cents,
  m.price_verified_at,
  m.photo_policy,
  m.closed_on,
  m.temp_closed,
  m.temp_closed_until,
  m.search,
  public.mjk_unaccent(m.name) AS name_folded,
  public.mjk_sort_name(m.name) AS sort_name,
  EXISTS (
    SELECT 1 FROM mk_list l JOIN mk_list_member mm ON mm.list_version_id = l.list_version_id
    WHERE mm.museum_id = m.id
  ) AS mk_list_member
FROM museum m
LEFT JOIN municipality mu ON mu.cbs_code = m.municipality_code
WHERE NOT m.hidden;

DROP INDEX museum_sort_idx;
CREATE INDEX museum_sort_idx ON museum (public.mjk_sort_name(name), id);

-- migrate:down
DROP INDEX museum_sort_idx;
CREATE INDEX museum_sort_idx ON museum (lower(public.mjk_unaccent(name)), id);

CREATE OR REPLACE VIEW pub_museum WITH (security_barrier) AS
SELECT
  m.id,
  m.slug,
  m.name,
  m.name_en,
  m.description_nl,
  m.description_en,
  m.street,
  m.house_number,
  m.postcode,
  m.place,
  m.municipality_code,
  mu.name AS municipality_name,
  mu.province_code,
  m.lat,
  m.lon,
  m.website,
  m.museumnl_url,
  m.registered,
  m.categories,
  m.museumkaart_status,
  m.mk_since,
  m.mk_until,
  m.mk_last_verified_at,
  m.admission_adult_cents,
  m.price_verified_at,
  m.photo_policy,
  m.closed_on,
  m.temp_closed,
  m.temp_closed_until,
  m.search,
  public.mjk_unaccent(m.name) AS name_folded,
  lower(public.mjk_unaccent(m.name)) AS sort_name,
  EXISTS (
    SELECT 1 FROM mk_list l JOIN mk_list_member mm ON mm.list_version_id = l.list_version_id
    WHERE mm.museum_id = m.id
  ) AS mk_list_member
FROM museum m
LEFT JOIN municipality mu ON mu.cbs_code = m.municipality_code
WHERE NOT m.hidden;

DROP FUNCTION public.mjk_sort_name(text);
