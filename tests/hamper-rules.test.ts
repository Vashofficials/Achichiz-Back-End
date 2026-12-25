import { describe, expect, it } from 'vitest';
import {
  boxDisplayName,
  boxSetupProblems,
  effectiveMax,
  evaluateHamper,
  type HamperBox,
  type HamperOption,
  type HamperStep,
} from '../src/modules/hamper/hamper.rules.js';
import { hamperLineKey } from '../src/modules/hamper/hamper.service.js';

const box = (over: Partial<HamperBox> = {}): HamperBox => ({
  id: 'box',
  handle: 'petite',
  name: 'Petite Ivory Rigid Gift Box (3 slots)',
  description: null,
  imageUrl: null,
  basePricePaise: 89_900,
  slotCapacity: 3,
  emptyWeightGrams: null,
  maxWeightGrams: 1_500,
  packagingId: null,
  packagingAvailableQty: 0,
  offered: true,
  hsnCode: null,
  gstRateBp: 0,
  cessRateBp: 0,
  ...over,
});

const steps: HamperStep[] = [
  { id: 'treats', templateId: 'box', position: 1, title: 'Treats', note: null, minChoices: 2, maxChoices: 4, stepKind: 'items' },
  { id: 'drinks', templateId: 'box', position: 2, title: 'Drinks', note: null, minChoices: 0, maxChoices: 2, stepKind: 'items' },
  { id: 'wrap', templateId: 'box', position: 3, title: 'Wrap', note: null, minChoices: 0, maxChoices: 1, stepKind: 'packaging' },
];

const option = (id: string, stepId: string, over: Partial<HamperOption> = {}): HamperOption => ({
  id,
  stepId,
  hamperItemId: `item-${id}`,
  variantId: null,
  packagingId: null,
  sku: id.toUpperCase(),
  label: `Item ${id}`,
  description: null,
  packSize: null,
  imageUrl: null,
  productHandle: null,
  pricePaise: 10_000,
  weightGrams: 100,
  slotsUsed: 1,
  position: 1,
  offered: true,
  availableQty: 10,
  hsnCode: null,
  gstRateBp: 0,
  cessRateBp: 0,
  ...over,
});

const options = [
  option('t1', 'treats', { pricePaise: 32_000 }),
  option('t2', 'treats', { pricePaise: 39_000, weightGrams: 130 }),
  option('t3', 'treats'),
  option('t4', 'treats'),
  option('t5', 'treats'),
  option('d1', 'drinks', { pricePaise: 55_000 }),
  option('d2', 'drinks', { slotsUsed: 2 }),
  option('w1', 'wrap', { pricePaise: 5_000, weightGrams: 20 }),
];

const evaluate = (ids: (string | [string, number])[], over: { box?: Partial<HamperBox>; quantity?: number; options?: HamperOption[] } = {}) =>
  evaluateHamper({
    box: box(over.box),
    steps,
    options: over.options ?? options,
    selections: ids.map((i) => (typeof i === 'string' ? { optionId: i, quantity: 1 } : { optionId: i[0], quantity: i[1] })),
    quantity: over.quantity ?? 1,
  });
const codes = (e: ReturnType<typeof evaluate>) => e.issues.map((i) => i.code);

describe('hamper rules', () => {
  it('adds up the box and its items exactly', () => {
    const e = evaluate(['t1', 't2', 'd1']);
    expect(e).toMatchObject({ unitPricePaise: 215_900, productWeightGrams: 330, itemCount: 3, slotsUsed: 3, issues: [] });
  });

  it('refuses more than the box holds, in the wording the page shows', () => {
    const e = evaluate(['t1', 't2', 't3', 'd1']);
    expect(codes(e)).toEqual(['hamper_over_capacity']);
    expect(e.issues[0]!.message).toBe(
      'Your current hamper contains 4 items. This box supports 3 slots. Remove an item or choose a larger box.',
    );
  });

  it('counts an item that takes two slots as two', () => {
    expect(evaluate(['t1', 't2', 'd2']).slotsUsed).toBe(4);
    expect(codes(evaluate(['t1', 't2', 'd2']))).toEqual(['hamper_over_capacity']);
    expect(evaluate(['t1', 't2', 'd2'], { box: { slotCapacity: 4 } }).issues).toEqual([]);
  });

  it('counts two of one item twice, and repeated ids as one choice', () => {
    expect(evaluate([['t1', 2]])).toMatchObject({ itemCount: 2, slotsUsed: 2, unitPricePaise: 153_900, issues: [] });
    expect(evaluate(['t1', 't1'])).toMatchObject({ itemCount: 2, components: [{ quantity: 2 }] });
  });

  it('gives wrapping no slot, and leaves it out of the item count', () => {
    expect(evaluate(['t1', 't2', 'd1', 'w1'])).toMatchObject({ itemCount: 3, slotsUsed: 3, issues: [], productWeightGrams: 350 });
  });

  it('enforces each step’s minimum and maximum', () => {
    expect(codes(evaluate(['t1']))).toEqual(['hamper_step_min']);
    expect(evaluate(['t1']).issues[0]!.message).toBe('Choose at least 2 from “Treats”. You have chosen 1.');
    expect(codes(evaluate(['t1', 't2', 't3', 't4', 't5'], { box: { slotCapacity: 9 } }))).toEqual(['hamper_step_max']);
    expect(effectiveMax({ maxChoices: 4, stepKind: 'items' }, 3)).toBe(3);
  });

  it('refuses an empty hamper', () => {
    expect(codes(evaluate([]))).toEqual(['hamper_empty', 'hamper_step_min']);
  });

  it('names an item that sold out, was switched off, or has no price', () => {
    const changed = (over: Partial<HamperOption>) =>
      evaluate(['t1', 't2'], { options: options.map((o) => (o.id === 't1' ? { ...o, ...over } : o)) });
    expect(changed({ availableQty: 0 }).issues).toMatchObject([
      { code: 'hamper_item_out_of_stock', optionId: 't1', message: '“Item t1” is out of stock. Please review your hamper.' },
    ]);
    expect(codes(changed({ offered: false }))).toEqual(['hamper_item_unavailable']);
    expect(codes(changed({ pricePaise: null }))).toEqual(['hamper_item_unavailable']);
  });

  it('keeps an id it does not know out of the message', () => {
    const e = evaluate(['t1', 't2', '186aaa62-b680-4912-9588-beda059c9a88']);
    expect(codes(e)).toEqual(['hamper_item_unavailable']);
    expect(e.issues[0]!.message).toBe('One of your selected items is currently unavailable. Please review your hamper.');
  });

  it('needs stock for every hamper, not only the first', () => {
    const scarce = options.map((o) => (o.id === 't1' ? { ...o, availableQty: 3 } : o));
    expect(evaluate(['t1', 't2'], { options: scarce, quantity: 3 }).issues).toEqual([]);
    const four = evaluate(['t1', 't2'], { options: scarce, quantity: 4 });
    expect(codes(four)).toEqual(['hamper_item_out_of_stock']);
    expect(four.availableQty).toBe(3);
  });

  it('counts the box itself only when staff count boxes', () => {
    expect(evaluate(['t1', 't2'], { box: { packagingId: 'p' } }).issues[0]!.code).toBe('hamper_box_unavailable');
    expect(evaluate(['t1', 't2'], { box: { packagingId: 'p', packagingAvailableQty: 1 } }).issues).toEqual([]);
  });

  it('keeps product weight and packed weight apart, and limits the packed one', () => {
    expect(evaluate(['t1', 't2']).packedWeightGrams).toBeNull();
    expect(evaluate(['t1', 't2'], { box: { emptyWeightGrams: 400 } })).toMatchObject({ productWeightGrams: 230, packedWeightGrams: 630 });
    expect(codes(evaluate(['t1', 't2'], { box: { emptyWeightGrams: 1_400 } }))).toEqual(['hamper_over_weight']);
  });

  it('taxes the whole hamper at its highest-rated part', () => {
    const taxed = options.map((o) =>
      o.id === 't1' ? { ...o, hsnCode: '1806', gstRateBp: 500 } : o.id === 't2' ? { ...o, hsnCode: '3406', gstRateBp: 1_800 } : o,
    );
    expect(evaluate(['t1', 't2'], { options: taxed })).toMatchObject({ gstRateBp: 1_800, hsnCode: '3406' });
  });

  it('tells hampers apart by box, items, quantities and card text only', () => {
    const a = hamperLineKey('b', [{ optionId: 'x', quantity: 1 }, { optionId: 'y', quantity: 1 }], null);
    expect(hamperLineKey('b', [{ optionId: 'y', quantity: 1 }, { optionId: 'x', quantity: 1 }], {})).toBe(a);
    expect(hamperLineKey('c', [{ optionId: 'x', quantity: 1 }, { optionId: 'y', quantity: 1 }], null)).not.toBe(a);
    expect(hamperLineKey('b', [{ optionId: 'x', quantity: 2 }, { optionId: 'y', quantity: 1 }], null)).not.toBe(a);
    expect(hamperLineKey('b', [{ optionId: 'x', quantity: 1 }, { optionId: 'y', quantity: 1 }], { Name: 'Asha' })).not.toBe(a);
  });

  it('will not publish a box nobody could finish', () => {
    const withOptions = steps.map((s) => ({ ...s, options: options.filter((o) => o.stepId === s.id) }));
    expect(boxSetupProblems({ slotCapacity: 3 }, withOptions)).toEqual([]);
    expect(boxSetupProblems({ slotCapacity: null }, withOptions)).toEqual(['Set how many slots the box has.']);
    expect(boxSetupProblems({ slotCapacity: 1 }, withOptions)[0]).toMatch(/at least 2 slots but the box has 1/);
    expect(boxSetupProblems({ slotCapacity: 3 }, [])).toEqual(['Add at least one step with items to choose from.']);
  });

  it('shows the box name without its slot count', () => {
    expect(boxDisplayName('Petite Ivory Rigid Gift Box (3 slots)')).toBe('Petite Ivory Rigid Gift Box');
    expect(boxDisplayName('Box (Large)')).toBe('Box (Large)');
  });
});
