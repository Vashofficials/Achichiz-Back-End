-- Occasions start switched off.
--
-- 0012 published all 54 at once. The owner wants an occasion on the website only after staff
-- switch it on, so the ones 0012 added go back to draft. An occasion staff made themselves, or
-- have saved since 0012 ran, does not match these times and keeps its status.

UPDATE content_pages
   SET status = 'draft', published_at = NULL
 WHERE kind = 'occasion'
   AND status = 'published'
   AND deleted_at IS NULL
   AND updated_at = created_at
   AND published_at = created_at;
