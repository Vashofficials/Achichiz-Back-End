import { z } from 'zod';
import { BUILDER_TEMPLATE_STATUSES, BUILDER_STEP_KINDS } from '../../db/schema/catalogue.js';
import { listQuery } from '../../lib/pagination.js';

/* ----------------------------------------------------------------- bodies */

export const builderOptionInput = z
  .object({
    id: z.uuid().optional().describe('Send it to keep an existing option. Carts refer to options by id.'),
    hamperItemId: z.uuid().nullable().optional().describe('The hamper item this option sells.'),
    variantId: z.uuid().nullable().optional().describe('Or the catalogue product variant it sells.'),
    packagingId: z.uuid().nullable().optional().describe('Or the packaging material it sells.'),
    label: z.string().trim().min(1).max(160).nullable().optional().describe('Overrides the item’s own name.'),
    pricePaise: z
      .number()
      .int()
      .min(0)
      .nullable()
      .optional()
      .describe('Overrides the item’s own price for this box only. Null follows the item.'),
    weightGrams: z.number().int().min(0).nullable().optional().describe('Overrides the item’s own weight.'),
    slotsUsed: z.number().int().min(1).max(50).default(1).describe('Slots one unit takes up in the box.'),
    position: z.number().int().describe('Display order within the step.'),
    isAvailable: z.boolean().default(true).describe('False hides the option from sale without removing it.'),
  })
  .refine((o) => [o.hamperItemId, o.variantId, o.packagingId].filter(Boolean).length === 1, {
    message: 'Choose exactly one item for each option.',
    path: ['hamperItemId'],
  });

export const builderStepInput = z
  .object({
    id: z.uuid().optional().describe('Send it to keep an existing step.'),
    position: z.number().int().min(1).describe('1-based step order. Unique within the box.'),
    title: z.string().trim().min(1).max(120).describe('Step heading, e.g. `Treats & Confections`.'),
    note: z.string().trim().max(240).nullable().optional().describe('Helper copy under the heading.'),
    minChoices: z.number().int().min(0).max(50).describe('0 makes the step optional.'),
    maxChoices: z.number().int().min(1).max(50).describe('Most units a shopper can choose here.'),
    stepKind: z.enum(BUILDER_STEP_KINDS).describe('`items` steps fill slots. `packaging` steps do not.'),
    options: z.array(builderOptionInput).max(100).describe('What the step offers.'),
  })
  .refine((s) => s.maxChoices >= s.minChoices, {
    message: 'The maximum cannot be lower than the minimum.',
    path: ['maxChoices'],
  });

export const createBuilderTemplateBody = z.object({
  handle: z.string().trim().min(1).max(120).describe('Lowercase, hyphenated. Unique.'),
  name: z.string().trim().min(1).max(160).describe('Box name.'),
  description: z.string().trim().max(400).nullable().optional().describe('One or two lines about the box.'),
  mediaId: z.uuid().nullable().optional().describe('Photograph of the box, from the media library.'),
  basePricePaise: z.number().int().min(0).describe('Price of the box alone, GST-inclusive, in paise.'),
  slotCapacity: z.number().int().min(1).max(50).nullable().optional().describe('How many slots the box has.'),
  position: z.number().int().min(0).optional().describe('Order on the website, lowest first.'),
  emptyWeightGrams: z.number().int().min(0).nullable().optional().describe('Empty box with its filler, in grams.'),
  maxWeightGrams: z.number().int().min(1).nullable().optional().describe('Heaviest the packed hamper may be.'),
  packagingId: z.uuid().nullable().optional().describe('Packaging material to count as stock for this box.'),
  hsnCode: z.string().trim().max(12).nullable().optional().describe('HSN code of the box itself.'),
  status: z.enum(BUILDER_TEMPLATE_STATUSES).default('draft').describe('Only `live` boxes are on the website.'),
  steps: z.array(builderStepInput).max(12).default([]).describe('The steps a shopper goes through, in order.'),
});

/** No `.default()` on a PATCH: an omitted field must stay as it is, not reset. */
export const updateBuilderTemplateBody = createBuilderTemplateBody
  .extend({
    status: z.enum(BUILDER_TEMPLATE_STATUSES),
    steps: z.array(builderStepInput).max(12).describe('Replaces every step. Omit to leave them alone.'),
  })
  .partial();

/* -------------------------------------------------------------- responses */

export const builderOptionView = z.object({
  id: z.uuid().describe('Option id.'),
  hamperItemId: z.uuid().nullable().describe('Hamper item, or null.'),
  variantId: z.uuid().nullable().describe('Product variant, or null.'),
  packagingId: z.uuid().nullable().describe('Packaging material, or null.'),
  label: z.string().nullable().describe('Name override, or null when it follows the item.'),
  pricePaise: z.number().int().nullable().describe('Price override, or null when it follows the item.'),
  weightGrams: z.number().int().nullable().describe('Weight override, or null when it follows the item.'),
  slotsUsed: z.number().int().describe('Slots one unit takes up.'),
  position: z.number().int().describe('Display order.'),
  isAvailable: z.boolean().describe('Switched on for this box.'),
  resolved: z
    .object({
      sku: z.string().describe('SKU of the item.'),
      label: z.string().describe('Name shown to shoppers.'),
      pricePaise: z.number().int().nullable().describe('Price charged. Null means it has none and cannot be sold.'),
      weightGrams: z.number().int().nullable().describe('Weight used.'),
      imageUrl: z.string().nullable().describe('Photograph shown, or null.'),
      availableQty: z.number().int().describe('Units in stock.'),
      offered: z.boolean().describe('False when the option or the item behind it is switched off.'),
    })
    .describe('What the website shows for this option right now.'),
});

export const builderStepView = z.object({
  id: z.uuid().describe('Step id.'),
  position: z.number().int().describe('Step order.'),
  title: z.string().describe('Heading.'),
  note: z.string().nullable().describe('Helper copy.'),
  minChoices: z.number().int().describe('Fewest units.'),
  maxChoices: z.number().int().describe('Most units.'),
  stepKind: z.enum(BUILDER_STEP_KINDS).describe('What the step collects.'),
  options: z.array(builderOptionView).describe('What it offers.'),
});

export const builderTemplateSummary = z.object({
  id: z.uuid().describe('Box id.'),
  handle: z.string().describe('URL slug.'),
  name: z.string().describe('Box name.'),
  description: z.string().nullable().describe('Short description.'),
  mediaId: z.uuid().nullable().describe('Photograph.'),
  basePricePaise: z.number().int().describe('Price of the box alone.'),
  slotCapacity: z.number().int().nullable().describe('Slots, or null when not set yet.'),
  position: z.number().int().describe('Order on the website.'),
  emptyWeightGrams: z.number().int().nullable().describe('Empty box with its filler.'),
  maxWeightGrams: z.number().int().nullable().describe('Heaviest the packed hamper may be.'),
  packagingId: z.uuid().nullable().describe('Packaging counted as stock for this box.'),
  hsnCode: z.string().nullable().describe('HSN code of the box.'),
  status: z.enum(BUILDER_TEMPLATE_STATUSES).describe('Only `live` boxes are on the website.'),
  createdAt: z.iso.datetime().describe('ISO-8601.'),
  updatedAt: z.iso.datetime().describe('ISO-8601.'),
});

export const builderTemplateDetail = builderTemplateSummary.extend({
  steps: z.array(builderStepView).describe('The steps, in order.'),
  setupProblems: z
    .array(z.string())
    .describe('Why the website does not offer this box yet, in plain words. Empty when it is ready.'),
});

export const builderTemplateListQuery = listQuery.extend({
  q: z.string().optional().describe('Matches the name or the handle.'),
  status: z.enum(BUILDER_TEMPLATE_STATUSES).optional().describe('Filter by status.'),
});
export type BuilderTemplateListQuery = z.infer<typeof builderTemplateListQuery>;
export type CreateBuilderTemplateBody = z.infer<typeof createBuilderTemplateBody>;
export type UpdateBuilderTemplateBody = z.infer<typeof updateBuilderTemplateBody>;
export type BuilderStepInput = z.infer<typeof builderStepInput>;
export type BuilderTemplateDetail = z.infer<typeof builderTemplateDetail>;
export type BuilderTemplateSummary = z.infer<typeof builderTemplateSummary>;
