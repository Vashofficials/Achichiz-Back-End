/**
 * Derived fields for content lists (homepage-cms, occasions, seo).
 */

import { and, count, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '../../config/db.js';
import { cmsSectionItems, menuItems, productCollections, products } from '../../db/schema/index.js';

type Row = Record<string, unknown>;

export async function enrichHomepageCms(rows: Row[]): Promise<Row[]> {
  if (rows.length === 0) return rows;

  const sectionIds = [...new Set(rows.map((r) => r.id).filter((v): v is string => typeof v === 'string'))];

  const itemCounts = sectionIds.length
    ? await db
        .select({
          sectionId: cmsSectionItems.sectionId,
          items: count(),
        })
        .from(cmsSectionItems)
        .where(inArray(cmsSectionItems.sectionId, sectionIds))
        .groupBy(cmsSectionItems.sectionId)
    : [];

  const map = new Map(itemCounts.map((s) => [s.sectionId, Number(s.items || 0)]));

  return rows.map((row) => ({
    ...row,
    items: typeof row.id === 'string' ? (map.get(row.id) || 0) : 0,
  }));
}

/** How many products on sale the linked collection holds, so staff can see an empty occasion. */
export async function enrichOccasionPages(rows: Row[]): Promise<Row[]> {
  const ids = rows.map((r) => r.collectionId).filter((v): v is string => typeof v === 'string');
  const counts = ids.length
    ? await db
        .select({ collectionId: productCollections.collectionId, products: count() })
        .from(productCollections)
        .innerJoin(products, eq(products.id, productCollections.productId))
        .where(
          and(
            inArray(productCollections.collectionId, ids),
            eq(products.status, 'active'),
            isNull(products.deletedAt),
          ),
        )
        .groupBy(productCollections.collectionId)
    : [];
  const byCollection = new Map(counts.map((c) => [c.collectionId, c.products]));
  return rows.map((row) => ({ ...row, products: byCollection.get(String(row.collectionId)) ?? 0 }));
}

export async function enrichSeoEntries(rows: Row[]): Promise<Row[]> {
  if (rows.length === 0) return rows;

  return rows.map((row) => ({
    ...row,
    metaLength: typeof row.metaDescription === 'string' ? row.metaDescription.length : 0,
    score: 0, // Requires integration with an SEO tool or analyzer
  }));
}

export async function enrichBlogs(rows: Row[]): Promise<Row[]> {
  if (rows.length === 0) return rows;
  return rows.map((row) => ({
    ...row,
    views: 0, // Mock view count until web analytics integration
  }));
}

export async function enrichMenus(rows: Row[]): Promise<Row[]> {
  if (rows.length === 0) return rows;
  const counts = await db
    .select({ menuId: menuItems.menuId, n: count() })
    .from(menuItems)
    .where(inArray(menuItems.menuId, rows.map((r) => String(r['id']))))
    .groupBy(menuItems.menuId);
  const byMenu = new Map(counts.map((c) => [c.menuId, c.n]));
  return rows.map((row) => ({ ...row, children: byMenu.get(String(row['id'])) ?? 0 }));
}

export async function enrichMediaLibrary(rows: Row[]): Promise<Row[]> {
  if (rows.length === 0) return rows;
  return rows.map((row) => ({
    ...row,
    usedIn: 0, // Would require checking usage across all content tables
  }));
}
