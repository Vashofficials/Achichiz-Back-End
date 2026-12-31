/**
 * Adds what staff need to judge a review: the product, the customer and the photos. The row
 * itself holds only their ids.
 */
import { eq, inArray } from 'drizzle-orm';
import { db } from '../../config/db.js';
import { products, reviews } from '../../db/schema/index.js';
import { findPhotos } from '../catalogue/reviews.service.js';

type Row = Record<string, unknown>;

export async function enrichReviews(rows: Row[]): Promise<Row[]> {
  const ids = rows.map((r) => r.id).filter((id) => typeof id === 'string');
  if (ids.length === 0) return rows;
  const [photos, names] = await Promise.all([
    findPhotos(ids),
    db
      .select({ id: reviews.id, product: products.title, customer: reviews.authorName })
      .from(reviews)
      .innerJoin(products, eq(products.id, reviews.productId))
      .where(inArray(reviews.id, ids)),
  ]);
  const byId = new Map(names.map((n) => [n.id, n]));
  return rows.map((r) => {
    const id = String(r.id);
    return {
      ...r,
      product: byId.get(id)?.product ?? null,
      customer: byId.get(id)?.customer ?? null,
      photos: (photos.get(id) ?? []).map((p) => p.url),
    };
  });
}
