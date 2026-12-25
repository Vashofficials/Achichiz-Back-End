/**
 * Derived fields for the hamper-items list.
 */

import { inArray, sql } from 'drizzle-orm';
import { db } from '../../config/db.js';
import { inventoryLevels, suppliers } from '../../db/schema/index.js';

type Row = Record<string, unknown>;

const idsIn = (rows: Row[], key: string): string[] => [
  ...new Set(rows.map((r) => r[key]).filter((v): v is string => typeof v === 'string')),
];

export async function enrichHamperItems(rows: Row[]): Promise<Row[]> {
  if (rows.length === 0) return rows;

  const supplierIds = idsIn(rows, 'supplierId');

  const supplierRows = supplierIds.length
    ? await db
        .select({ id: suppliers.id, name: suppliers.name })
        .from(suppliers)
        .where(inArray(suppliers.id, supplierIds))
    : [];

  const supplierById = new Map(supplierRows.map((s) => [s.id, s]));

  const ids = idsIn(rows, 'id');
  const stockRows = ids.length
    ? await db
        .select({
          hamperItemId: inventoryLevels.hamperItemId,
          availableQty: sql<number>`sum(${inventoryLevels.availableQty})::int`,
        })
        .from(inventoryLevels)
        .where(inArray(inventoryLevels.hamperItemId, ids))
        .groupBy(inventoryLevels.hamperItemId)
    : [];
  const stockById = new Map(stockRows.map((s) => [s.hamperItemId, s.availableQty]));

  return rows.map((row) => {
    const enriched: Row = { ...row, availableQty: stockById.get(String(row.id)) ?? 0 };

    if (typeof row.supplierId === 'string') {
      const supplier = supplierById.get(row.supplierId);
      if (supplier) enriched.supplierName = supplier.name;
    }

    return enriched;
  });
}
