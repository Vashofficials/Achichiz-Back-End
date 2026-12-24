-- 0009_opening_stock_december_2026.sql
--
-- One-time opening stock: 50 units for each of the 54 variants Achichiz listed on
-- 24 December 2026.
--
-- Only touches a variant that is live, sits at zero, and has no stock history, so
-- a count staff have already entered is left alone. Deleted variants that share a
-- SKU are excluded by `deleted_at`. Every change is written to the ledger, because
-- on-hand must always equal the sum of its movements.
--
-- On a fresh database none of these SKUs exist and this does nothing.

WITH stocked AS (
  UPDATE inventory_levels il
     SET on_hand_qty = 50, last_movement_at = now()
    FROM product_variants pv
    JOIN products p ON p.id = pv.product_id AND p.deleted_at IS NULL
    CROSS JOIN (SELECT id FROM warehouses WHERE status = 'active' AND deleted_at IS NULL ORDER BY is_default DESC, code LIMIT 1) w
   WHERE il.variant_id = pv.id
     AND il.warehouse_id = w.id
     AND pv.deleted_at IS NULL
     AND il.on_hand_qty = 0
     AND il.reserved_qty = 0
     AND NOT EXISTS (SELECT 1 FROM stock_movements sm WHERE sm.inventory_level_id = il.id)
     AND pv.sku IN (
       'ACH-BAMB-BTL-INS-001',
       'ACH-BAMB-TMB-HND-002',
       'ACH-WHEAT-BTL-INS-003',
       'ACH-CORK-DIA-STD-005',
       'ACH-BAMB-DIA-STD-007',
       'ACH-BAMB-KCH-STD-008',
       'ACH-CORK-KCH-STD-009',
       'ACH-CORK-PEN-STD-011',
       'ACH-CORK-CDH-STD-012',
       'ACH-WOOD-CND-ROS-003',
       'ACH-SOY-CND-HNG-004',
       'ACH-ROSE-CND-FRG-005',
       'ACH-DAIS-CND-JAR-006',
       'ACH-DAIS-CND-007',
       'ACH-DAIS-CND-007-P6',
       'ACH-DAIS-CND-007-P12',
       'ACH-TEAL-CND-STD-008',
       'ACH-LAD-CND-009',
       'ACH-KJK-CND-010',
       'ACH-CPL-CND-011',
       'ACH-JAR-CND-012',
       'ACH-TERR-BLK-PND-001',
       'ACH-TERR-HXG-PND-002',
       'ACH-TERR-KTK-PND-003',
       'ACH-BAM-BLK-PND-004',
       'ACH-TERR-SMC-PND-005',
       'ACH-TERR-BLU-PND-006',
       'ACH-TERR-YLW-PND-007',
       'ACH-TERR-RED-PND-008',
       'ACH-TERR-RED-PND-009',
       'ACH-TERR-OVL-PND-010',
       'ACH-TERR-RGD-NKL-011',
       'ACH-TERR-LVG-NKL-012',
       'ACH-TERR-LAV-NKL-013',
       'ACH-TERR-BLG-PND-014',
       'ACH-TERR-GRB-NKL-015',
       'ACH-TERR-GLD-NKL-016',
       'ACH-TERR-SLV-NKL-017',
       'ACH-TERR-BLU-CHK-018',
       'ACH-TERR-PKS-NKL-019',
       'ACH-TERR-GLD-NKL-020',
       'ACH-TERR-SLV-NKL-021',
       'ACH-TERR-FLR-ERR-023',
       'ACH-TERR-RDB-ERR-024',
       'ACH-TERR-BRD-JHK-025',
       'ACH-TERR-JHK-ERR-026',
       'ACH-TERR-YLW-JHK-027',
       'ACH-TERR-BLB-ERR-028',
       'ACH-TERR-BLG-ERR-029',
       'ACH-TERR-MUL-ERR-030',
       'ACH-TERR-GRS-ERR-031',
       'ACH-TERR-RED-DNG-032',
       'ACH-TERR-SLV-ERR-033',
       'ACH-TERR-ANT-ERR-034'
     )
  RETURNING il.id
)
INSERT INTO stock_movements (inventory_level_id, movement_type, quantity_delta, balance_after, reference_type, reference_label, note)
SELECT id, 'adjustment', 50, 50, 'import', 'OPENING-2026-12', 'Opening stock for the December 2026 catalogue'
  FROM stocked;
