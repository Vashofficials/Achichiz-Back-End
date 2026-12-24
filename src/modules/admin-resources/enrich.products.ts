/**
 * Derived fields for the products list.
 *
 * A product has no price, SKU or stock of its own: those live on its variants
 * and their inventory levels. The console showed ₹0, 0 stock and 0 variants on
 * every row because the products table is all it had.
 *
 * One query per kind of thing, whatever the page size. Not one per row.
 */

import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../../config/db.js';
import { collections, designers, inventoryLevels, mediaAssets, productMedia, productVariants } from '../../db/schema/index.js';

type Row = Record<string, unknown>;

const idsIn = (rows: Row[], key: string): string[] => [
  ...new Set(rows.map((r) => r[key]).filter((v): v is string => typeof v === 'string')),
];

export async function enrichProducts(rows: Row[]): Promise<Row[]> {
  if (rows.length === 0) return rows;

  const productIds = idsIn(rows, 'id');
  const collectionIds = idsIn(rows, 'primaryCollectionId');
  const designerIds = idsIn(rows, 'designerId');

  const [variantRows, stockRows, imageRows, collectionRows, designerRows] = await Promise.all([
    // Default variant first, so the first row per product is the one the
    // storefront leads with.
    db
      .select({ productId: productVariants.productId, sku: productVariants.sku, pricePaise: productVariants.pricePaise })
      .from(productVariants)
      .where(and(inArray(productVariants.productId, productIds), isNull(productVariants.deletedAt)))
      .orderBy(desc(productVariants.isDefault), asc(productVariants.position), asc(productVariants.sku)),
    db
      .select({
        productId: productVariants.productId,
        onHand: sql<number>`sum(${inventoryLevels.onHandQty})::int`,
        available: sql<number>`sum(${inventoryLevels.availableQty})::int`,
      })
      .from(inventoryLevels)
      .innerJoin(productVariants, eq(productVariants.id, inventoryLevels.variantId))
      .where(and(inArray(productVariants.productId, productIds), isNull(productVariants.deletedAt)))
      .groupBy(productVariants.productId),
    // The gallery's first image. Sent with the row because the console otherwise
    // makes one media request per product, enough to hit the rate limit.
    db
      .selectDistinctOn([productMedia.productId], {
        productId: productMedia.productId,
        url: sql<string>`coalesce(${mediaAssets.cdnUrl}, ${mediaAssets.url})`,
      })
      .from(productMedia)
      .innerJoin(mediaAssets, eq(mediaAssets.id, productMedia.mediaId))
      .where(
        and(inArray(productMedia.productId, productIds), eq(mediaAssets.kind, 'image'), isNull(mediaAssets.deletedAt)),
      )
      .orderBy(asc(productMedia.productId), asc(productMedia.position)),
    collectionIds.length
      ? db
          .select({ id: collections.id, title: collections.title })
          .from(collections)
          .where(inArray(collections.id, collectionIds))
      : Promise.resolve([]),
    designerIds.length
      ? db.select({ id: designers.id, name: designers.name }).from(designers).where(inArray(designers.id, designerIds))
      : Promise.resolve([]),
  ]);

  const variantsByProduct = new Map<string, (typeof variantRows)[number][]>();
  for (const variant of variantRows) {
    variantsByProduct.set(variant.productId, [...(variantsByProduct.get(variant.productId) ?? []), variant]);
  }
  const stockByProduct = new Map(stockRows.map((s) => [s.productId, s]));
  const imageByProduct = new Map(imageRows.map((i) => [i.productId, i.url]));
  const collectionTitles = new Map(collectionRows.map((c) => [c.id, c.title]));
  const designerNames = new Map(designerRows.map((d) => [d.id, d.name]));

  return rows.map((row) => {
    const variants = variantsByProduct.get(row['id'] as string) ?? [];
    const stock = stockByProduct.get(row['id'] as string);
    const lead = variants[0];

    return {
      ...row,
      sku: lead?.sku ?? null,
      /** The default variant's price. Null, not 0, when there is no variant to price. */
      pricePaise: lead?.pricePaise ?? null,
      variantCount: variants.length,
      onHandStock: stock?.onHand ?? 0,
      availableStock: stock?.available ?? 0,
      thumbnail: imageByProduct.get(row['id'] as string) ?? null,
      primaryCollectionTitle: collectionTitles.get(row['primaryCollectionId'] as string) ?? null,
      designerName: designerNames.get(row['designerId'] as string) ?? null,
    };
  });
}
