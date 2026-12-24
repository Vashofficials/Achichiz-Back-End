import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { db } from '../../config/db.js';
import { inventoryLevels, warehouses } from '../../db/schema/index.js';

/**
 * Every variant is stocked somewhere, starting at zero in the default warehouse
 * (or the first one by code when none is flagged, the same choice checkout makes).
 *
 * Without a level row a new variant is missing from the Inventory screen and an
 * adjustment against it is refused (`no_inventory_level`), so there was no way in
 * the console to give a newly added product any stock.
 *
 * Runs on update as well as create, which costs one no-op insert and repairs a
 * variant that was created while no warehouse existed.
 */
export async function ensureVariantInventoryLevel(variantId: string): Promise<void> {
  const [warehouse] = await db
    .select({ id: warehouses.id })
    .from(warehouses)
    .where(and(eq(warehouses.status, 'active'), isNull(warehouses.deletedAt)))
    .orderBy(desc(warehouses.isDefault), asc(warehouses.code))
    .limit(1);
  if (!warehouse) return;

  const [existing] = await db
    .select({ id: inventoryLevels.id })
    .from(inventoryLevels)
    .where(eq(inventoryLevels.variantId, variantId))
    .limit(1);
  if (existing) return;

  await db.insert(inventoryLevels).values({ variantId, warehouseId: warehouse.id }).onConflictDoNothing();
}
