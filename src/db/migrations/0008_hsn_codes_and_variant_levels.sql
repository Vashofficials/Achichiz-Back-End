-- 0008_hsn_codes_and_variant_levels.sql
--
-- Two gaps that stopped new products from going live.
--
-- 1. HSN codes. `products.hsn_code` references `hsn_codes`, and there is no admin
--    API for that table, so a heading that is not here cannot be used at all.
--    Rates come from Achichiz's GST workbook. They are the rates in force since
--    the 22 September 2025 revision, hence the effective date.
--
-- 2. Inventory levels. Creating a variant did not create its stock row, so new
--    variants were missing from the Inventory screen and could not be adjusted.
--    The API now creates one with every variant; this backfills the ones made
--    before that. Matched by variant id, never by SKU: re-created products reuse
--    the SKUs of deleted ones.

INSERT INTO hsn_codes (code, description, is_service) VALUES
  ('3924', 'Tableware, kitchenware and other household articles of plastics', false),
  ('4503', 'Articles of natural cork', false),
  ('9608', 'Ball point pens, felt tipped pens and markers, fountain pens and similar', false),
  ('9617', 'Vacuum flasks and other vacuum vessels, complete with cases', false)
ON CONFLICT (code) DO NOTHING;

-- Skipped where a current rate already exists, so this never fights a rate that
-- was entered by hand.
INSERT INTO gst_rates (hsn_code, rate_bp, effective_from)
SELECT v.code, v.rate_bp, DATE '2025-09-22'
  FROM (VALUES ('3924', 1800), ('4503', 500), ('9608', 1800), ('9617', 1800)) AS v(code, rate_bp)
 WHERE NOT EXISTS (
   SELECT 1 FROM gst_rates gr
    WHERE gr.hsn_code = v.code
      AND (gr.effective_to IS NULL OR gr.effective_to > DATE '2025-09-22'));

INSERT INTO inventory_levels (variant_id, warehouse_id, on_hand_qty)
SELECT pv.id, w.id, 0
  FROM product_variants pv
  JOIN products p ON p.id = pv.product_id AND p.deleted_at IS NULL
  -- The default warehouse, or the first by code. The same choice checkout makes.
  CROSS JOIN (SELECT id FROM warehouses WHERE status = 'active' AND deleted_at IS NULL ORDER BY is_default DESC, code LIMIT 1) w
 WHERE pv.deleted_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM inventory_levels il WHERE il.variant_id = pv.id);
