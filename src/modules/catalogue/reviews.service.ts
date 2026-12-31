/**
 * Public review reads.
 *
 * The summary is derived from the same `status = 'published'` set as the list, deliberately:
 * `products.rating_avg` is a denormalised column that can lag moderation, and a star average
 * that disagrees with the reviews printed under it is the kind of detail customers notice and
 * stop trusting the rest of the page over.
 */

import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../../config/db.js';
import {
  customers,
  mediaAssets,
  orderLines,
  orders,
  products,
  productVariants,
  reviewPhotos,
  reviews,
} from '../../db/schema/index.js';
import { invalidateCatalogueCache } from './catalogue.service.js';
import { ConflictError, NotFoundError, UnprocessableError } from '../../lib/errors.js';

export type ReviewSort = 'recent' | 'rating_desc' | 'rating_asc' | 'featured';

export type ListReviewsQuery = {
  page: number;
  perPage: number;
  sort: ReviewSort;
  rating?: number | undefined;
};

const publishedOnly = (productId: string) =>
  and(eq(reviews.productId, productId), eq(reviews.status, 'published'), isNull(reviews.deletedAt));

async function requireProduct(handle: string) {
  const [product] = await db
    .select({ id: products.id })
    .from(products)
    .where(and(eq(products.handle, handle), isNull(products.deletedAt)))
    .limit(1);
  if (!product) throw new NotFoundError('Product', handle);
  return product;
}

export type ReviewInput = {
  rating: number;
  title?: string | undefined;
  body?: string | undefined;
  photoIds?: string[] | undefined;
};

type Photo = { id: string; url: string };

/** Only plain photo formats: these are shown to other shoppers. */
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/** The first line of a delivered order in which this customer bought the product. */
async function findDeliveredLine(productId: string, customerId: string) {
  const [line] = await db
    .select({ lineId: orderLines.id, name: customers.fullName })
    .from(orderLines)
    .innerJoin(orders, eq(orders.id, orderLines.orderId))
    .innerJoin(productVariants, eq(productVariants.id, orderLines.variantId))
    .innerJoin(customers, eq(customers.id, orders.customerId))
    .where(
      and(
        eq(orders.customerId, customerId),
        eq(orders.status, 'delivered'),
        eq(productVariants.productId, productId),
      ),
    )
    .orderBy(asc(orders.placedAt), asc(orderLines.id))
    .limit(1);
  return line ?? null;
}

const ownReview = (productId: string, customerId: string) =>
  and(eq(reviews.productId, productId), eq(reviews.customerId, customerId), isNull(reviews.deletedAt));

/** Photos of several reviews at once, in the customer's order. */
export async function findPhotos(reviewIds: string[]): Promise<Map<string, Photo[]>> {
  const byReview = new Map<string, Photo[]>();
  if (reviewIds.length === 0) return byReview;
  const rows = await db
    .select({
      reviewId: reviewPhotos.reviewId,
      id: mediaAssets.id,
      url: sql<string>`coalesce(${mediaAssets.cdnUrl}, ${mediaAssets.url})`,
    })
    .from(reviewPhotos)
    .innerJoin(mediaAssets, eq(mediaAssets.id, reviewPhotos.mediaId))
    .where(and(inArray(reviewPhotos.reviewId, reviewIds), isNull(mediaAssets.deletedAt)))
    .orderBy(asc(reviewPhotos.position));
  for (const { reviewId, ...photo } of rows)
    byReview.set(reviewId, [...(byReview.get(reviewId) ?? []), photo]);
  return byReview;
}

async function checkPhotos(photoIds: string[] = []): Promise<string[]> {
  const ids = [...new Set(photoIds)];
  if (ids.length === 0) return ids;
  const found = await db
    .select({ id: mediaAssets.id })
    .from(mediaAssets)
    .where(
      and(
        inArray(mediaAssets.id, ids),
        inArray(mediaAssets.mimeType, PHOTO_TYPES),
        isNull(mediaAssets.deletedAt),
      ),
    );
  if (found.length !== ids.length)
    throw new UnprocessableError(
      'One of your photos could not be used. Please add it again as a JPG, PNG or WEBP picture.',
      'review_photo_invalid',
    );
  return ids;
}

const photoRows = (reviewId: string, ids: string[]) =>
  ids.map((mediaId, position) => ({ reviewId, mediaId, position }));

/** Save a customer's review of something they received. Staff decide whether it is shown. */
export async function submitReview(
  handle: string,
  customerId: string,
  input: ReviewInput,
): Promise<{ status: 'pending' }> {
  const product = await requireProduct(handle);

  const bought = await findDeliveredLine(product.id, customerId);
  if (!bought) {
    throw new UnprocessableError(
      'You can review this product after your order for it is delivered.',
      'review_needs_delivery',
    );
  }

  const already = () => new ConflictError('You have already reviewed this product. Thank you.');
  const [existing] = await db
    .select({ id: reviews.id })
    .from(reviews)
    .where(ownReview(product.id, customerId))
    .limit(1);
  if (existing) throw already();
  const photoIds = await checkPhotos(input.photoIds);

  await db.transaction(async (tx) => {
    // The earliest delivered line is always the one used, so two taps at once meet on the
    // unique index and only one is stored.
    const [saved] = await tx
      .insert(reviews)
      .values({
        productId: product.id,
        customerId,
        orderLineId: bought.lineId,
        authorName: bought.name || 'Achichiz customer',
        rating: input.rating,
        title: input.title || null,
        body: input.body || null,
        status: 'pending',
      })
      .onConflictDoNothing()
      .returning({ id: reviews.id });
    if (!saved) throw already();
    if (photoIds.length > 0) await tx.insert(reviewPhotos).values(photoRows(saved.id, photoIds));
  });
  return { status: 'pending' };
}

/** What the customer wrote before, and whether they may write now. */
export async function getMine(handle: string, customerId: string) {
  const product = await requireProduct(handle);
  const [review] = await db
    .select({
      id: reviews.id,
      rating: reviews.rating,
      title: reviews.title,
      body: reviews.body,
      status: reviews.status,
    })
    .from(reviews)
    .where(ownReview(product.id, customerId))
    .limit(1);
  if (!review)
    return {
      canReview: (await findDeliveredLine(product.id, customerId)) !== null,
      review: null,
    };
  const { id, ...own } = review;
  return { canReview: true, review: { ...own, photos: (await findPhotos([id])).get(id) ?? [] } };
}

/** Replace the customer's own review. Changed text is checked by staff again before it shows. */
export async function updateMine(
  handle: string,
  customerId: string,
  input: ReviewInput,
): Promise<{ status: 'pending' }> {
  const product = await requireProduct(handle);
  const photoIds = await checkPhotos(input.photoIds);
  await db.transaction(async (tx) => {
    const [saved] = await tx
      .update(reviews)
      .set({
        rating: input.rating,
        title: input.title || null,
        body: input.body || null,
        status: 'pending',
        isFeatured: false,
        moderatedBy: null,
        moderatedAt: null,
        submittedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(ownReview(product.id, customerId))
      .returning({ id: reviews.id });
    if (!saved) throw new NotFoundError('Review', handle);
    await tx.delete(reviewPhotos).where(eq(reviewPhotos.reviewId, saved.id));
    if (photoIds.length > 0) await tx.insert(reviewPhotos).values(photoRows(saved.id, photoIds));
  });
  // It may have been published, so the product's stars can change.
  await invalidateCatalogueCache();
  return { status: 'pending' };
}

export async function listForProduct(handle: string, query: ListReviewsQuery) {
  const product = await requireProduct(handle);

  // One pass for the summary: count, mean, and the five histogram buckets. Doing this in SQL
  // rather than over the page keeps it correct regardless of pagination.
  const [stats] = await db
    .select({
      count: sql<number>`count(*)::int`,
      avg: sql<number | null>`avg(${reviews.rating})::float`,
      r1: sql<number>`count(*) filter (where ${reviews.rating} = 1)::int`,
      r2: sql<number>`count(*) filter (where ${reviews.rating} = 2)::int`,
      r3: sql<number>`count(*) filter (where ${reviews.rating} = 3)::int`,
      r4: sql<number>`count(*) filter (where ${reviews.rating} = 4)::int`,
      r5: sql<number>`count(*) filter (where ${reviews.rating} = 5)::int`,
    })
    .from(reviews)
    .where(publishedOnly(product.id));

  const orderBy = {
    recent: [desc(reviews.submittedAt)],
    rating_desc: [desc(reviews.rating), desc(reviews.submittedAt)],
    rating_asc: [asc(reviews.rating), desc(reviews.submittedAt)],
    featured: [desc(reviews.isFeatured), desc(reviews.submittedAt)],
  }[query.sort];

  const rows = await db
    .select({
      id: reviews.id,
      authorName: reviews.authorName,
      rating: reviews.rating,
      title: reviews.title,
      body: reviews.body,
      isFeatured: reviews.isFeatured,
      isVerifiedPurchase: sql<boolean>`${reviews.orderLineId} IS NOT NULL`,
      submittedAt: reviews.submittedAt,
    })
    .from(reviews)
    .where(
      and(
        publishedOnly(product.id),
        query.rating === undefined ? undefined : eq(reviews.rating, query.rating),
      ),
    )
    .orderBy(...orderBy)
    .limit(query.perPage)
    .offset((query.page - 1) * query.perPage);
  const photos = await findPhotos(rows.map((r) => r.id));

  return {
    acceptsReviews: true as const,
    summary: {
      // Round to one decimal — the UI shows "4.3", and an unrounded float renders as 4.333….
      ratingAvg: stats?.avg == null ? null : Math.round(stats.avg * 10) / 10,
      reviewCount: stats?.count ?? 0,
      distribution: [stats?.r1 ?? 0, stats?.r2 ?? 0, stats?.r3 ?? 0, stats?.r4 ?? 0, stats?.r5 ?? 0],
    },
    items: rows.map((r) => ({
      id: r.id,
      authorName: r.authorName,
      rating: r.rating,
      title: r.title,
      body: r.body,
      isFeatured: r.isFeatured,
      isVerifiedPurchase: r.isVerifiedPurchase,
      photos: photos.get(r.id) ?? [],
      submittedAt: r.submittedAt.toISOString(),
    })),
  };
}
