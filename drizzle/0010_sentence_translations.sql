-- Paragraphs and notes are now translated sentence by sentence, under ids
-- like "b12.0". Drop their old whole-paragraph Chinese and let the next
-- visit translate them again; headings and captions keep theirs. Every
-- article with blocks loses its lease too, also one whose first section is
-- still on its way, so a run started before this cannot write the old form.
UPDATE "articles" SET
  "translations" = "translations" - ARRAY(
    SELECT b->>'id' FROM jsonb_array_elements("blocks") b
    WHERE b->>'kind' IN ('paragraph', 'note')
  ),
  "translation_status" = NULL,
  "worker" = NULL
WHERE "blocks" IS NOT NULL;
