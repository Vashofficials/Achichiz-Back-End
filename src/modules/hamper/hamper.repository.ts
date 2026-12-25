/**
 * Drizzle queries for Build Your Own Hamper. No business rules, no HTTP.
 *
 * An option's label, price and weight are overrides. When one is NULL the value
 * comes from the thing the option points at: a hamper item, a catalogue product
 * variant, or a packaging material. Resolving that here, in one query, is what
 * keeps the builder page, the cart and the checkout on the same numbers.
 */

import { and, asc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { db, type Executor } from '../../config/db.js';
import {
  builderStepOptions,
  builderTemplates,
  builderTemplateSteps,
  hamperItems,
  mediaAssets,
  packagingMaterials,
  productMedia,
  products,
  productVariants,
} from '../../db/schema/index.js';
import type { HamperBox, HamperOption, HamperStep } from './hamper.rules.js';

const mediaUrl = (mediaId: SQL): SQL<string | null> => sql<string | null>`(
  SELECT coalesce(${mediaAssets.cdnUrl}, ${mediaAssets.url}) FROM ${mediaAssets}
   WHERE ${mediaAssets.id} = ${mediaId} AND ${mediaAssets.deletedAt} IS NULL)`;

const productImage: SQL<string | null> = sql<string | null>`(
  SELECT coalesce(${mediaAssets.cdnUrl}, ${mediaAssets.url})
    FROM ${productMedia}
    JOIN ${mediaAssets} ON ${mediaAssets.id} = ${productMedia.mediaId} AND ${mediaAssets.deletedAt} IS NULL
   WHERE ${productMedia.productId} = ${products.id} AND ${mediaAssets.kind} = 'image'
   ORDER BY ${productMedia.position} ASC
   LIMIT 1)`;

/** The rate in force today, the same lookup the cart uses for a product line. */
const gstRate = (hsn: SQL, column: 'rate_bp' | 'cess_bp'): SQL<number> => sql<number>`coalesce((
  SELECT gr.${sql.raw(column)} FROM gst_rates gr
   WHERE gr.hsn_code = ${hsn}
     AND gr.effective_from <= current_date
     AND (gr.effective_to IS NULL OR gr.effective_to > current_date)
   ORDER BY gr.effective_from DESC
   LIMIT 1), 0)`;

const optionHsn = sql`coalesce(${hamperItems.hsnCode}, ${products.hsnCode})`;

/** A variant's own label only says something when the product has more than one. */
const variantLabel = sql`nullif(nullif(${productVariants.optionLabel}, 'Standard'), 'Default')`;

/* ------------------------------------------------------------------ boxes */

export async function findBoxes(where: SQL | undefined, exec: Executor = db): Promise<HamperBox[]> {
  return exec
    .select({
      id: builderTemplates.id,
      handle: builderTemplates.handle,
      name: builderTemplates.name,
      description: builderTemplates.description,
      imageUrl: mediaUrl(sql`${builderTemplates.mediaId}`),
      offered: sql<boolean>`(${builderTemplates.status} = 'live' AND ${builderTemplates.deletedAt} IS NULL)`,
      basePricePaise: builderTemplates.basePricePaise,
      slotCapacity: builderTemplates.slotCapacity,
      emptyWeightGrams: builderTemplates.emptyWeightGrams,
      maxWeightGrams: builderTemplates.maxWeightGrams,
      packagingId: builderTemplates.packagingId,
      packagingAvailableQty: sql<number>`coalesce((
        SELECT sum(il.available_qty)::int FROM inventory_levels il
         WHERE il.packaging_id = ${builderTemplates.packagingId}), 0)`,
      hsnCode: builderTemplates.hsnCode,
      gstRateBp: gstRate(sql`${builderTemplates.hsnCode}`, 'rate_bp'),
      cessRateBp: gstRate(sql`${builderTemplates.hsnCode}`, 'cess_bp'),
    })
    .from(builderTemplates)
    .where(where)
    .orderBy(asc(builderTemplates.position), asc(builderTemplates.basePricePaise), asc(builderTemplates.name));
}

export const liveBox: SQL = and(
  eq(builderTemplates.status, 'live'),
  isNull(builderTemplates.deletedAt),
) as SQL;

export async function findBoxesByIds(ids: readonly string[], exec: Executor = db): Promise<HamperBox[]> {
  if (ids.length === 0) return [];
  return findBoxes(inArray(builderTemplates.id, [...ids]), exec);
}

/* ------------------------------------------------------------------ steps */

export async function findSteps(templateIds: readonly string[], exec: Executor = db): Promise<HamperStep[]> {
  if (templateIds.length === 0) return [];
  return exec
    .select({
      id: builderTemplateSteps.id,
      templateId: builderTemplateSteps.templateId,
      position: builderTemplateSteps.position,
      title: builderTemplateSteps.title,
      note: builderTemplateSteps.note,
      stepKind: builderTemplateSteps.stepKind,
      minChoices: builderTemplateSteps.minChoices,
      maxChoices: builderTemplateSteps.maxChoices,
    })
    .from(builderTemplateSteps)
    .where(inArray(builderTemplateSteps.templateId, [...templateIds]))
    .orderBy(asc(builderTemplateSteps.templateId), asc(builderTemplateSteps.position));
}

/* ---------------------------------------------------------------- options */

export async function findOptions(stepIds: readonly string[], exec: Executor = db): Promise<HamperOption[]> {
  if (stepIds.length === 0) return [];
  return exec
    .select({
      id: builderStepOptions.id,
      stepId: builderStepOptions.stepId,
      position: builderStepOptions.position,
      hamperItemId: builderStepOptions.hamperItemId,
      variantId: builderStepOptions.variantId,
      packagingId: builderStepOptions.packagingId,
      sku: sql<string>`coalesce(${hamperItems.sku}, ${productVariants.sku}, ${packagingMaterials.sku})`,
      label: sql<string>`coalesce(${builderStepOptions.label}, ${hamperItems.name},
        ${products.title} || coalesce(' (' || ${variantLabel} || ')', ''), ${packagingMaterials.name})`,
      description: sql<string | null>`coalesce(${hamperItems.description}, ${products.subtitle})`,
      packSize: sql<string | null>`coalesce(${hamperItems.packSize}, ${variantLabel})`,
      imageUrl: sql<string | null>`coalesce(${mediaUrl(sql`${hamperItems.mediaId}`)}, ${productImage})`,
      productHandle: products.handle,
      pricePaise: sql<number | null>`coalesce(${builderStepOptions.pricePaise}, ${hamperItems.pricePaise},
        ${productVariants.pricePaise})`.mapWith((v: unknown) => (v === null ? null : Number(v))),
      weightGrams: sql<number | null>`coalesce(${builderStepOptions.weightGrams}, ${hamperItems.weightGrams},
        ${productVariants.weightGrams})`,
      slotsUsed: builderStepOptions.slotsUsed,
      offered: sql<boolean>`(${builderStepOptions.isAvailable} AND coalesce(
        CASE WHEN ${hamperItems.id} IS NOT NULL
             THEN ${hamperItems.status} = 'active' AND ${hamperItems.deletedAt} IS NULL END,
        CASE WHEN ${productVariants.id} IS NOT NULL
             THEN ${productVariants.status} = 'active' AND ${productVariants.deletedAt} IS NULL
              AND ${products.status} = 'active' AND ${products.deletedAt} IS NULL END,
        CASE WHEN ${packagingMaterials.id} IS NOT NULL
             THEN ${packagingMaterials.status} = 'active' AND ${packagingMaterials.deletedAt} IS NULL END,
        false))`,
      availableQty: sql<number>`coalesce((
        SELECT sum(il.available_qty)::int FROM inventory_levels il
         WHERE il.hamper_item_id = ${builderStepOptions.hamperItemId}
            OR il.variant_id = ${builderStepOptions.variantId}
            OR il.packaging_id = ${builderStepOptions.packagingId}), 0)`,
      hsnCode: sql<string | null>`${optionHsn}`,
      gstRateBp: gstRate(optionHsn, 'rate_bp'),
      cessRateBp: gstRate(optionHsn, 'cess_bp'),
    })
    .from(builderStepOptions)
    .leftJoin(hamperItems, eq(hamperItems.id, builderStepOptions.hamperItemId))
    .leftJoin(productVariants, eq(productVariants.id, builderStepOptions.variantId))
    .leftJoin(products, eq(products.id, productVariants.productId))
    .leftJoin(packagingMaterials, eq(packagingMaterials.id, builderStepOptions.packagingId))
    .where(inArray(builderStepOptions.stepId, [...stepIds]))
    .orderBy(asc(builderStepOptions.position), asc(builderStepOptions.id));
}
