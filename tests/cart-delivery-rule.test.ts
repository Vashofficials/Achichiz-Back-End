import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as settingsRepo from '../src/modules/admin-settings/admin-settings.repository.js';
import * as cartRepo from '../src/modules/cart/cart.repository.js';
import { loadCartState, resolveOwnedCart } from '../src/modules/cart/cart.service.js';
import { getDeliveryPricing } from '../src/modules/admin-settings/admin-settings.service.js';

/**
 * The cart priced delivery from FREE_SHIPPING_THRESHOLD_PAISE / SHIPPING_FEE_PAISE
 * while checkout used the delivery methods set in the admin (and ignored any price
 * set for standard delivery), so the two could show
 * different delivery charges for one basket. Both must use the admin's methods.
 */
const cart = { id: 'cart-1', couponCode: null } as unknown as cartRepo.CartRow;

const packOfSix = (quantity: number) =>
  ({
    id: 'line-1',
    variantId: 'v1',
    productId: 'p1',
    collectionIds: [],
    quantity,
    unitPricePaise: 15_645,
    snapshotUnitPricePaise: 15_645,
    gstRateBp: 500,
    cessRateBp: 0,
    availableQty: 50,
    sellable: true,
    title: 'Daisy Candle',
  }) as unknown as cartRepo.CartPricingLineRow;

describe('cart delivery charge', () => {
  const methods = (standard: object) =>
    vi.spyOn(settingsRepo, 'getSettingsGroup').mockResolvedValue([
      { id: 'standard', apiValue: 'standard', label: 'Standard', eta: '', enabled: true, ...standard },
      { id: 'express', apiValue: 'scheduled', label: 'Express', eta: '', pricePaise: 19_900, enabled: true },
    ] as never);

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(cartRepo, 'findLineAddOns').mockResolvedValue([]);
    vi.spyOn(cartRepo, 'findHamperLines').mockResolvedValue([]);
    methods({ pricePaise: 7_900, freeAbovePaise: 99_900 });
  });

  it('uses the same delivery prices as checkout when none are passed', async () => {
    vi.spyOn(cartRepo, 'findPricingLines').mockResolvedValue([packOfSix(2)]);
    const deliveryPricing = await getDeliveryPricing();

    for (const deliveryType of ['standard', 'scheduled'] as const) {
      const fromCart = (await loadCartState(cart, { deliveryType })).breakdown;
      const fromCheckout = (await loadCartState(cart, { deliveryType, deliveryPricing })).breakdown;
      expect(fromCart.shippingPaise).toBe(deliveryPricing.surcharges[deliveryType]);
      expect(fromCart.totalPaise).toBe(fromCheckout.totalPaise);
    }
  });

  it('charges standard delivery below the threshold and not from it', async () => {
    const lines = vi.spyOn(cartRepo, 'findPricingLines');
    lines.mockResolvedValue([packOfSix(6)]); // ₹938.70
    expect((await loadCartState(cart)).breakdown.shippingPaise).toBe(7_900);
    lines.mockResolvedValue([packOfSix(7)]); // ₹1,095.15
    expect((await loadCartState(cart)).breakdown.shippingPaise).toBe(0);
  });

  it('keeps delivery free for settings saved before the threshold existed', async () => {
    methods({ pricePaise: 0 });
    vi.spyOn(cartRepo, 'findPricingLines').mockResolvedValue([packOfSix(2)]);
    expect((await loadCartState(cart)).breakdown.shippingPaise).toBe(0);
  });

  it('defaults to the published policy: ₹49 below ₹299, standard only', async () => {
    vi.spyOn(settingsRepo, 'getSettingsGroup').mockResolvedValue(null as never);
    expect(await getDeliveryPricing()).toMatchObject({
      surcharges: { standard: 4_900 },
      freeThresholdPaise: 29_900,
      enabledTypes: ['standard'],
    });
  });

  it('reconciles two packs of six: line, subtotal, delivery, round-off and total', async () => {
    vi.spyOn(cartRepo, 'findPricingLines').mockResolvedValue([packOfSix(2)]);
    const { breakdown } = await loadCartState(cart);
    expect(breakdown.lines[0]?.lineTotalPaise).toBe(31_290);
    expect(breakdown.subtotalPaise).toBe(31_290);
    expect(breakdown.roundOffPaise).toBe(10);
    expect(breakdown.totalPaise).toBe(31_290 + 7_900 + 10);
  });
});

describe("the owner's delivery rule of 28 Dec 2026", () => {
  it.each([
    [10_000, 4_900],
    [29_899, 4_900],
    [29_900, 0],
    [30_000, 0],
    [100_000, 0],
  ])('an order of %i paise pays %i paise for delivery', async (unitPricePaise, expected) => {
    vi.restoreAllMocks();
    vi.spyOn(settingsRepo, 'getSettingsGroup').mockResolvedValue(null as never);
    vi.spyOn(cartRepo, 'findLineAddOns').mockResolvedValue([]);
    vi.spyOn(cartRepo, 'findHamperLines').mockResolvedValue([]);
    vi.spyOn(cartRepo, 'findPricingLines').mockResolvedValue([{ ...packOfSix(1), unitPricePaise }]);
    expect((await loadCartState(cart)).breakdown.shippingPaise).toBe(expected);
  });
});

describe('Buy Now', () => {
  const line = [{ ...packOfSix(1), sellable: true }];

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(cartRepo, 'findPricingLines').mockResolvedValue(line);
    vi.spyOn(cartRepo, 'findHamperLines').mockResolvedValue([]);
  });

  it('checks out the one-off cart and leaves the customer’s own cart alone', async () => {
    const oneOff = { id: 'one-off', customerId: null, stage: 'cart' } as unknown as cartRepo.CartRow;
    vi.spyOn(cartRepo, 'findCartByToken').mockResolvedValue(oneOff);
    const own = vi.spyOn(cartRepo, 'findOpenCartByCustomer');
    const update = vi.spyOn(cartRepo, 'updateCart');
    expect(await resolveOwnedCart('cust-1', 'token-123', { buyNow: true })).toBe(oneOff);
    expect(own).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('refuses a cart that belongs to someone else, and a missing token', async () => {
    vi.spyOn(cartRepo, 'findCartByToken').mockResolvedValue({ id: 'x', customerId: 'cust-2', stage: 'cart' } as never);
    await expect(resolveOwnedCart('cust-1', 'token-123', { buyNow: true })).rejects.toThrow();
    await expect(resolveOwnedCart('cust-1', undefined, { buyNow: true })).rejects.toThrow('empty');
  });
});
