/**
 * Build Your Own Hamper contracts shared by the cart and the orders.
 *
 * The request side carries ids and quantities. It carries no money, no weight
 * and no slot count: all three are read from the database.
 */

import { z } from 'zod';

export const hamperSelectionInput = z.object({
  optionId: z.uuid().describe('Option id from `GET /v1/hamper-builder/templates/:handle`.'),
  quantity: z.number().int().min(1).max(50).default(1).describe('Units of that option in ONE hamper.'),
});

/** What an order line keeps. The catalogue will change; the order must not. */
export const hamperSnapshotComponent = z.object({
  optionId: z.uuid().describe('Builder option the shopper chose.'),
  itemKey: z.string().describe('The stock item behind it: `item:<id>`, `variant:<id>` or `packaging:<id>`.'),
  stepTitle: z.string().describe('Step it was chosen in, e.g. `Treats & Confections`.'),
  sku: z.string().describe('SKU of the stock item. What the packer picks.'),
  label: z.string().describe('Item name.'),
  packSize: z.string().nullable().describe('Pack size, e.g. `Set of 4`, or null.'),
  imageUrl: z.string().nullable().describe('Photograph of the item, or null when staff have not added one.'),
  quantity: z.number().int().describe('Units in ONE hamper.'),
  slotsUsed: z.number().int().describe('Slots these units take up in the box.'),
  unitPricePaise: z.number().int().describe('Price of one unit, GST-inclusive, in paise.'),
  weightGrams: z.number().int().nullable().describe('Weight of one unit in grams, or null when not recorded.'),
});

export const hamperSnapshot = z.object({
  templateId: z.uuid().describe('Box (builder template) id.'),
  templateHandle: z.string().describe('Box handle.'),
  boxName: z.string().describe('Box name as the shopper saw it.'),
  boxImageUrl: z.string().nullable().describe('Photograph of the box, or null.'),
  boxPricePaise: z.number().int().describe('Price of the box itself, GST-inclusive, in paise.'),
  slotCapacity: z.number().int().nullable().describe('Slots the box has.'),
  slotsUsed: z.number().int().describe('Slots the chosen items take up.'),
  itemCount: z.number().int().describe('Units chosen, not counting wrapping.'),
  productWeightGrams: z.number().int().describe('Weight of the chosen products.'),
  packedWeightGrams: z
    .number()
    .int()
    .nullable()
    .describe('Weight of box, filler and products. Null until the empty box has a recorded weight.'),
  components: z.array(hamperSnapshotComponent).describe('Everything in the hamper, in step order.'),
});

export const hamperIssue = z.object({
  code: z
    .string()
    .describe(
      '`hamper_box_unavailable`, `hamper_empty`, `hamper_item_unavailable`, `hamper_item_out_of_stock`, ' +
        '`hamper_over_capacity`, `hamper_step_min`, `hamper_step_max` or `hamper_over_weight`.',
    ),
  message: z.string().describe('Written for the shopper. Show it verbatim.'),
  optionId: z.uuid().nullable().describe('The option it is about, or null when it is about the whole hamper.'),
  stepId: z.uuid().nullable().describe('The step it is about, or null.'),
});

/** On a cart line: the same hamper, live, plus whatever is wrong with it now. */
export const cartHamper = hamperSnapshot.extend({
  components: z.array(
    hamperSnapshotComponent.extend({
      available: z.boolean().describe('False when the item is gone or there is not enough of it.'),
    }),
  ),
  issues: z.array(hamperIssue).describe('Empty when the hamper can be ordered as it is.'),
});

export type HamperSnapshot = z.infer<typeof hamperSnapshot>;
export type CartHamper = z.infer<typeof cartHamper>;
