/**
 * Derived fields for the product-variants list.
 *
 * The console showed a raw `productId` UUID as the product column, because the
 * variants table is all it had. Stock was not shown at all.
 *
 * Both are added here rather than as `columns` entries: `columns` is
 * `Record<string, PgColumn>` because `filterable` and `sortable` index into it
 * and hand the result to `eq()` and `orderBy()`, so a joined expression cannot
 * live there without letting a filter compile against something that is not a
 * column.
 *
 * THREE queries per page, whatever the page size — one for the products, one for
 * the inventory levels, one for the active warehouses. Not one per row.
 */

import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '../../config/db.js';
import { inventoryLevels, products, warehouses } from '../../db/schema/index.js';

type Row = Record<string, unknown>;

const idsIn = (rows: Row[], key: string): string[] => [
  ...new Set(rows.map((r) => r[key]).filter((v): v is string => typeof v === 'string')),
];

export async function enrichProductVariants(rows: Row[]): Promise<Row[]> {
  if (rows.length === 0) return rows;

  const productIds = idsIn(rows, 'productId');
  const variantIds = idsIn(rows, 'id');

  const [productRows, stockRows, activeWarehouses] = await Promise.all([
    productIds.length
      ? db
          .select({ id: products.id, title: products.title, handle: products.handle, status: products.status })
          .from(products)
          .where(inArray(products.id, productIds))
      : Promise.resolve([]),
    variantIds.length
      ? db
          .select({
            variantId: inventoryLevels.variantId,
            warehouseId: inventoryLevels.warehouseId,
            warehouseName: warehouses.name,
            onHandQty: inventoryLevels.onHandQty,
            reservedQty: inventoryLevels.reservedQty,
          })
          .from(inventoryLevels)
          .innerJoin(warehouses, eq(warehouses.id, inventoryLevels.warehouseId))
          .where(inArray(inventoryLevels.variantId, variantIds))
          .orderBy(desc(warehouses.isDefault), asc(warehouses.code))
      : Promise.resolve([]),
    // The default first, the same choice checkout makes.
    db
      .select({ id: warehouses.id, name: warehouses.name })
      .from(warehouses)
      .where(and(eq(warehouses.status, 'active'), isNull(warehouses.deletedAt)))
      .orderBy(desc(warehouses.isDefault), asc(warehouses.code)),
  ]);

  const productById = new Map(productRows.map((p) => [p.id, p]));
  const levelsByVariant = new Map<string | null, (typeof stockRows)[number][]>();
  for (const level of stockRows) {
    levelsByVariant.set(level.variantId, [...(levelsByVariant.get(level.variantId) ?? []), level]);
  }

  return rows.map((row) => {
    const product = typeof row['productId'] === 'string' ? productById.get(row['productId']) : undefined;
    const levels = (typeof row['id'] === 'string' ? levelsByVariant.get(row['id']) : undefined) ?? [];
    // `on_hand` is what is physically there; `reserved` is spoken for by orders
    // that have not shipped. Available is the difference.
    const onHand = levels.reduce((sum, l) => sum + l.onHandQty, 0);
    const reserved = levels.reduce((sum, l) => sum + l.reservedQty, 0);

    return {
      ...row,
      // Flat fields, per the task brief's preferred shape. `productId` is
      // untouched, so nothing that already reads it breaks.
      productTitle: product?.title ?? null,
      productHandle: product?.handle ?? null,
      productStatus: product?.status ?? null,
      availableStock: Math.max(0, onHand - reserved),
      reservedStock: reserved,
      // Per warehouse, because that is what a stock adjustment addresses. Every
      // active warehouse is listed, at zero where the variant has no level yet, so
      // the console always has somewhere to put a new variant's first stock.
      stockLevels: [
        ...activeWarehouses.map((w) => {
          const level = levels.find((l) => l.warehouseId === w.id);
          return {
            warehouseId: w.id,
            warehouseName: w.name,
            onHandQty: level?.onHandQty ?? 0,
            reservedQty: level?.reservedQty ?? 0,
          };
        }),
        // Stock still sitting in a warehouse that is no longer active.
        ...levels
          .filter((l) => !activeWarehouses.some((w) => w.id === l.warehouseId))
          .map(({ variantId: _variantId, ...level }) => level),
      ],
    };
  });
}
