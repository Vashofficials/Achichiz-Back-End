/**
 * Build Your Own Hamper: the rules, and nothing else.
 *
 * Pure on purpose, like `checkout.pricing.ts`. It takes the box, its steps and
 * its options as they were just read from the database, plus the ids and
 * quantities the shopper chose, and answers three questions: what is in the
 * hamper, what does it cost, and what is wrong with it.
 *
 * The cart, the checkout and the storefront all ask the same function, so a
 * hamper that the page accepts is a hamper that the checkout accepts.
 *
 * Nothing here takes a price, a weight or a slot count from the client.
 */
import type { BasisPoints, Paise } from '../../lib/money.js';

export type HamperStepKind = 'packaging' | 'items' | 'personalisation' | 'review';

export type HamperBox = {
  id: string;
  handle: string;
  name: string;
  description: string | null;
  imageUrl: string | null;
  /** Live, not deleted. */
  offered: boolean;
  basePricePaise: Paise;
  slotCapacity: number | null;
  emptyWeightGrams: number | null;
  maxWeightGrams: number | null;
  /** The physical box, when staff count its stock. */
  packagingId: string | null;
  packagingAvailableQty: number;
  hsnCode: string | null;
  gstRateBp: BasisPoints;
  cessRateBp: BasisPoints;
};

export type HamperStep = {
  id: string;
  templateId: string;
  position: number;
  title: string;
  note: string | null;
  stepKind: HamperStepKind;
  minChoices: number;
  maxChoices: number;
};

export type HamperOption = {
  id: string;
  stepId: string;
  position: number;
  hamperItemId: string | null;
  variantId: string | null;
  packagingId: string | null;
  sku: string;
  label: string;
  description: string | null;
  packSize: string | null;
  imageUrl: string | null;
  /** Set only when the option is a catalogue product with a page of its own. */
  productHandle: string | null;
  /** NULL until staff give the item a price. It cannot be sold until they do. */
  pricePaise: Paise | null;
  weightGrams: number | null;
  slotsUsed: number;
  /** The option is switched on AND the item behind it is active. */
  offered: boolean;
  availableQty: number;
  hsnCode: string | null;
  gstRateBp: BasisPoints;
  cessRateBp: BasisPoints;
};

/** What a cart line stores. `label` lets a removed option still be named. */
export type HamperSelection = { optionId: string; quantity: number; label?: string | undefined };

export type HamperIssueCode =
  | 'hamper_box_unavailable'
  | 'hamper_empty'
  | 'hamper_item_unavailable'
  | 'hamper_item_out_of_stock'
  | 'hamper_over_capacity'
  | 'hamper_step_min'
  | 'hamper_step_max'
  | 'hamper_over_weight';

export type HamperIssue = {
  code: HamperIssueCode;
  /** Written for the shopper. */
  message: string;
  optionId: string | null;
  stepId: string | null;
};

export type HamperComponent = {
  option: HamperOption;
  step: HamperStep;
  quantity: number;
  slotsUsed: number;
  unitPricePaise: Paise;
  available: boolean;
};

export type HamperEvaluation = {
  components: HamperComponent[];
  /** Units chosen in `items` steps. Wrapping is not an item. */
  itemCount: number;
  slotsUsed: number;
  unitPricePaise: Paise;
  productWeightGrams: number;
  /** Box, filler and products. NULL until staff enter the weight of the empty box. */
  packedWeightGrams: number | null;
  /** How many of this exact hamper could be packed from stock right now. */
  availableQty: number;
  hsnCode: string | null;
  gstRateBp: BasisPoints;
  cessRateBp: BasisPoints;
  issues: HamperIssue[];
};

/** No limit of its own: a box whose stock nobody counts never runs out here. */
const UNCOUNTED = 9_999;

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** "Petite Ivory Rigid Gift Box (3 slots)" → "Petite Ivory Rigid Gift Box". */
export const boxDisplayName = (name: string): string => name.replace(/\s*\(\d{1,2} slots?\)\s*$/i, '');

/** Identity of the physical thing behind an option, the same in every box. */
export function itemKeyOf(source: {
  hamperItemId: string | null;
  variantId: string | null;
  packagingId: string | null;
}): string {
  if (source.variantId) return `variant:${source.variantId}`;
  if (source.hamperItemId) return `item:${source.hamperItemId}`;
  return `packaging:${source.packagingId ?? ''}`;
}

/**
 * The most a shopper can choose in a step. A step may allow four treats, but not
 * in a box with three slots.
 */
export const effectiveMax = (step: Pick<HamperStep, 'maxChoices' | 'stepKind'>, slotCapacity: number | null): number =>
  step.stepKind === 'items' && slotCapacity !== null ? Math.min(step.maxChoices, slotCapacity) : step.maxChoices;

/** Collapse repeated ids, so `[a, a]` and `[a × 2]` are the same hamper. */
export function normaliseSelections(selections: readonly HamperSelection[]): HamperSelection[] {
  const byId = new Map<string, HamperSelection>();
  for (const s of selections) {
    const seen = byId.get(s.optionId);
    if (seen) seen.quantity += s.quantity;
    else byId.set(s.optionId, { ...s });
  }
  return [...byId.values()].sort((a, b) => (a.optionId < b.optionId ? -1 : a.optionId > b.optionId ? 1 : 0));
}

export function evaluateHamper(input: {
  box: HamperBox;
  steps: readonly HamperStep[];
  options: readonly HamperOption[];
  selections: readonly HamperSelection[];
  /** Units of the finished hamper, for the stock test. */
  quantity: number;
}): HamperEvaluation {
  const { box, quantity } = input;
  const steps = [...input.steps].sort((a, b) => a.position - b.position);
  const stepById = new Map(steps.map((s) => [s.id, s]));
  const optionById = new Map(input.options.map((o) => [o.id, o]));
  const issues: HamperIssue[] = [];
  const components: HamperComponent[] = [];

  if (!box.offered || box.slotCapacity === null) {
    issues.push({
      code: 'hamper_box_unavailable',
      message: `“${boxDisplayName(box.name)}” is not available right now. Please choose another box.`,
      optionId: null,
      stepId: null,
    });
  }

  for (const selection of normaliseSelections(input.selections)) {
    const option = optionById.get(selection.optionId);
    const step = option ? stepById.get(option.stepId) : undefined;
    if (!option || !step) {
      issues.push({
        code: 'hamper_item_unavailable',
        message: selection.label
          ? `“${selection.label}” is no longer available. Please review your hamper.`
          : 'One of your selected items is currently unavailable. Please review your hamper.',
        optionId: selection.optionId,
        stepId: null,
      });
      continue;
    }

    const offered = option.offered && option.pricePaise !== null;
    const inStock = option.availableQty >= selection.quantity * quantity;
    if (!offered) {
      issues.push({
        code: 'hamper_item_unavailable',
        message: `“${option.label}” is no longer available. Please review your hamper.`,
        optionId: option.id,
        stepId: step.id,
      });
    } else if (!inStock) {
      issues.push({
        code: 'hamper_item_out_of_stock',
        message:
          option.availableQty <= 0
            ? `“${option.label}” is out of stock. Please review your hamper.`
            : `Only ${option.availableQty} of “${option.label}” are left. Please review your hamper.`,
        optionId: option.id,
        stepId: step.id,
      });
    }

    components.push({
      option,
      step,
      quantity: selection.quantity,
      slotsUsed: step.stepKind === 'items' ? option.slotsUsed * selection.quantity : 0,
      unitPricePaise: option.pricePaise ?? 0,
      available: offered && inStock,
    });
  }

  components.sort((a, b) => a.step.position - b.step.position || a.option.position - b.option.position);

  const items = components.filter((c) => c.step.stepKind === 'items');
  const itemCount = items.reduce((n, c) => n + c.quantity, 0);
  const slotsUsed = components.reduce((n, c) => n + c.slotsUsed, 0);

  if (components.length === 0 && issues.every((i) => i.code !== 'hamper_item_unavailable')) {
    issues.push({
      code: 'hamper_empty',
      message: 'Your hamper is empty. Choose at least one item.',
      optionId: null,
      stepId: null,
    });
  }

  if (box.slotCapacity !== null && slotsUsed > box.slotCapacity) {
    const holds = slotsUsed === itemCount ? `contains ${plural(itemCount, 'item')}` : `needs ${plural(slotsUsed, 'slot')}`;
    issues.push({
      code: 'hamper_over_capacity',
      message:
        `Your current hamper ${holds}. This box supports ${plural(box.slotCapacity, 'slot')}. ` +
        'Remove an item or choose a larger box.',
      optionId: null,
      stepId: null,
    });
  }

  for (const step of steps) {
    if (step.stepKind !== 'items' && step.stepKind !== 'packaging') continue;
    const chosen = components.filter((c) => c.step.id === step.id).reduce((n, c) => n + c.quantity, 0);
    if (chosen < step.minChoices) {
      issues.push({
        code: 'hamper_step_min',
        message: `Choose at least ${step.minChoices} from “${step.title}”. You have chosen ${chosen}.`,
        optionId: null,
        stepId: step.id,
      });
    } else if (chosen > step.maxChoices) {
      issues.push({
        code: 'hamper_step_max',
        message: `Choose up to ${step.maxChoices} from “${step.title}”. You have chosen ${chosen}.`,
        optionId: null,
        stepId: step.id,
      });
    }
  }

  const productWeightGrams = components.reduce((g, c) => g + (c.option.weightGrams ?? 0) * c.quantity, 0);
  const packedWeightGrams = box.emptyWeightGrams === null ? null : box.emptyWeightGrams + productWeightGrams;
  if (box.maxWeightGrams !== null && (packedWeightGrams ?? productWeightGrams) > box.maxWeightGrams) {
    issues.push({
      code: 'hamper_over_weight',
      message: `This box can carry up to ${box.maxWeightGrams} g. Remove an item or choose a larger box.`,
      optionId: null,
      stepId: null,
    });
  }

  // The physical box is stock too, when staff count it.
  const boxQty = box.packagingId === null ? UNCOUNTED : box.packagingAvailableQty;
  if (boxQty < quantity && !issues.some((i) => i.code === 'hamper_box_unavailable')) {
    issues.push({
      code: 'hamper_box_unavailable',
      message:
        boxQty <= 0
          ? `“${boxDisplayName(box.name)}” is out of stock. Please choose another box.`
          : `Only ${boxQty} of “${boxDisplayName(box.name)}” are left.`,
      optionId: null,
      stepId: null,
    });
  }

  const missing = issues.some((i) => i.code === 'hamper_item_unavailable' || (i.code === 'hamper_box_unavailable' && boxQty >= quantity));
  const availableQty = missing
    ? 0
    : components.reduce((n, c) => Math.min(n, Math.floor(Math.max(0, c.option.availableQty) / c.quantity)), boxQty);

  // One price for several different goods is a mixed supply, and a mixed supply is
  // taxed as its highest-rated part (CGST Act 2017, s. 2(74) and s. 8(b)).
  const taxed = [box, ...components.map((c) => c.option)].reduce((top, x) =>
    x.gstRateBp > top.gstRateBp || (x.gstRateBp === top.gstRateBp && top.hsnCode === null) ? x : top,
  );

  return {
    components,
    itemCount,
    slotsUsed,
    unitPricePaise: box.basePricePaise + components.reduce((p, c) => p + c.unitPricePaise * c.quantity, 0),
    productWeightGrams,
    packedWeightGrams,
    availableQty: Math.max(0, availableQty),
    hsnCode: taxed.hsnCode,
    gstRateBp: taxed.gstRateBp,
    cessRateBp: Math.max(box.cessRateBp, ...components.map((c) => c.option.cessRateBp)),
    issues,
  };
}

/* ------------------------------------------------------------ set-up check */

/**
 * What stops a box from being sold as configured. Staff see these when they try
 * to publish; the storefront hides a box that has any.
 */
export function boxSetupProblems(
  box: Pick<HamperBox, 'slotCapacity'>,
  steps: readonly (Pick<HamperStep, 'title' | 'stepKind' | 'minChoices' | 'maxChoices'> & {
    options: readonly { slotsUsed: number }[];
  })[],
): string[] {
  const problems: string[] = [];
  if (box.slotCapacity === null) problems.push('Set how many slots the box has.');

  const choosing = steps.filter((s) => s.stepKind === 'items' || s.stepKind === 'packaging');
  if (!choosing.some((s) => s.stepKind === 'items' && s.options.length > 0)) {
    problems.push('Add at least one step with items to choose from.');
  }

  let minimumSlots = 0;
  for (const step of choosing) {
    if (step.maxChoices < step.minChoices) {
      problems.push(`“${step.title}” allows fewer choices than it asks for.`);
    }
    if (step.minChoices > 0 && step.options.length === 0) {
      problems.push(`“${step.title}” asks for ${step.minChoices} but has nothing to choose.`);
      continue;
    }
    if (step.stepKind === 'items' && step.minChoices > 0) {
      minimumSlots += step.minChoices * Math.min(...step.options.map((o) => o.slotsUsed));
    }
  }
  if (box.slotCapacity !== null && minimumSlots > box.slotCapacity) {
    problems.push(
      `The steps ask for at least ${plural(minimumSlots, 'slot')} but the box has ${box.slotCapacity}. ` +
        'Lower a minimum or raise the box size.',
    );
  }
  return problems;
}
