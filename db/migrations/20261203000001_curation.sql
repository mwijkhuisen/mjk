-- migrate:up
-- P3c PR 3 (A§7.5, A§14; owner Q7): a member's "Meld een wijziging" is a pending museum_change with origin `report`
-- and its reporter; the optional note the member writes is stored with it, 1 to 500 code points under P3a's text
-- rule (line breaks allowed; no other control or bidi character, written as ARE escapes, never raw characters), and
-- only on a report: the sync and the curation tooling never write one. The admin host shows it as text and nowhere
-- else does. mjk_api's table-level INSERT on museum_change already covers the new column; mjk_worker gets nothing,
-- and mjk_ssr reads no base table. Retention (A§13.2): the note goes with reporter_id (P3d).
ALTER TABLE museum_change ADD COLUMN note text CHECK (
  char_length(note) BETWEEN 1 AND 500
  AND note !~ '[\u0001-\u0009\u000B-\u001F\u007F-\u009F\u2028\u2029\u202A-\u202E\u2066-\u2069]'
);
ALTER TABLE museum_change ADD CONSTRAINT museum_change_note_report CHECK (note IS NULL OR origin = 'report');

-- migrate:down
ALTER TABLE museum_change DROP CONSTRAINT museum_change_note_report;
ALTER TABLE museum_change DROP COLUMN note;
