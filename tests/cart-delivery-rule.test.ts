import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as settingsRepo from '../src/modules/admin-settings/admin-settings.repository.js';
import * as cartRepo from '../src/modules/cart/cart.repository.js';
import { loadCartState } from '../src/modules/cart/cart.service.js';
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

  it('defaults to the published policy: ₹79 below ₹999', async () => {
    vi.spyOn(settingsRepo, 'getSettingsGroup').mockResolvedValue(null as never);
    expect(await getDeliveryPricing()).toMatchObject({
      surcharges: { standard: 7_900, scheduled: 24_900, same_day: 49_900 },
      freeThresholdPaise: 99_900,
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
