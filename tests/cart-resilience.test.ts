import { describe, expect, it, vi, beforeEach } from 'vitest';
import * as cartService from '../src/modules/cart/cart.service.js';
import * as cartRepo from '../src/modules/cart/cart.repository.js';

describe('Cart Token Resilience Tests', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('creates a fresh cart when adding a line with a stale/non-existent cart token (never throws Cart was not found)', async () => {
    // Stale token that does not exist in the database
    const staleToken = 'stale-token-from-old-session';
    vi.spyOn(cartRepo, 'findCartByToken').mockResolvedValue(null);

    // Mirrors `carts.$inferSelect`. The contact columns are `email`/`mobile`, not
    // `contactEmail`/`contactPhone`, and the abandonment columns are not optional.
    const createdCart: cartRepo.CartRow = {
      id: '11111111-1111-1111-1111-111111111111',
      anonToken: 'fresh-new-token-12345',
      customerId: null,
      stage: 'cart',
      currency: 'INR',
      couponCode: null,
      email: null,
      mobile: null,
      convertedOrderId: null,
      abandonedAt: null,
      recoveryState: 'not_sent',
      recoverySentAt: null,
      expiresAt: new Date(Date.now() + 86_400_000),
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    vi.spyOn(cartRepo, 'createCart').mockResolvedValue(createdCart);
    vi.spyOn(cartRepo, 'findCartById').mockResolvedValue(createdCart);

    // Mock variant for add
    vi.spyOn(cartRepo, 'findVariantForAdd').mockResolvedValue({
      variantId: 'var-123',
      productId: 'prod-123',
      productHandle: 'chain-pendant-set',
      title: 'Chain Pendant Set',
      variantLabel: 'Size',
      sku: 'CPS-01',
      pricePaise: 39900,
      availableQty: 10,
      sellable: true,
      isPersonalisable: false,
    });
    vi.spyOn(cartRepo, 'findAddOnsByIds').mockResolvedValue([]);
    vi.spyOn(cartRepo, 'findLineByKey').mockResolvedValue(null);
    vi.spyOn(cartRepo, 'insertLine').mockResolvedValue('line-1');
    vi.spyOn(cartRepo, 'insertLineAddOns').mockResolvedValue();
    vi.spyOn(cartRepo, 'touchCart').mockResolvedValue();

    // Mock pricing lines
    vi.spyOn(cartRepo, 'findPricingLines').mockResolvedValue([
      {
        id: 'line-1',
        lineKey: 'var-123::',
        variantId: 'var-123',
        productId: 'prod-123',
        productHandle: 'chain-pendant-set',
        collectionIds: [],
        quantity: 1,
        unitPricePaise: 39900,
        snapshotUnitPricePaise: 39900,
        hsnCode: '7117',
        gstRateBp: 1800,
        cessRateBp: 0,
        availableQty: 10,
        sellable: true,
        title: 'Chain Pendant Set',
        variantLabel: 'Size',
        sku: 'CPS-01',
        imageUrl: null,
        personalisation: null,
        createdAt: new Date(),
      },
    ]);
    vi.spyOn(cartRepo, 'findLineAddOns').mockResolvedValue([]);

    // Call addLine with stale token
    const res = await cartService.addLine(staleToken, {
      variantId: 'var-123',
      quantity: 1,
      addOns: [],
    });

    expect(res).toBeDefined();
    expect(res.token).toBe('fresh-new-token-12345');
    expect(res.lines).toHaveLength(1);
    // `noUncheckedIndexedAccess` is on, so an index read is `T | undefined`.
    expect(res.lines[0]?.variantId).toBe('var-123');
    expect(res.itemCount).toBe(1);
  });

  it('returns emptyCartResponse on clearCart when token is missing or unknown', async () => {
    vi.spyOn(cartRepo, 'findCartByToken').mockResolvedValue(null);

    const res = await cartService.clearCart('non-existent-token');
    expect(res).toBeDefined();
    expect(res.id).toBeNull();
    expect(res.lines).toHaveLength(0);
    expect(res.itemCount).toBe(0);
  });

  it('returns emptyCartResponse on getCart when token does not exist', async () => {
    vi.spyOn(cartRepo, 'findCartByToken').mockResolvedValue(null);

    const res = await cartService.getCart('unknown-token');
    expect(res).toBeDefined();
    expect(res.id).toBeNull();
    expect(res.lines).toHaveLength(0);
    expect(res.itemCount).toBe(0);
  });
});

describe('getCart after checkout (ACH-P2-018)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  const convertedCart: cartRepo.CartRow = {
    id: '22222222-2222-2222-2222-222222222222',
    anonToken: 'token-of-a-cart-that-became-an-order',
    customerId: '33333333-3333-3333-3333-333333333333',
    stage: 'converted',
    currency: 'INR',
    couponCode: null,
    email: null,
    mobile: null,
    convertedOrderId: '44444444-4444-4444-4444-444444444444',
    abandonedAt: null,
    recoveryState: 'not_sent',
    recoverySentAt: null,
    expiresAt: new Date(Date.now() + 86_400_000),
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  it('does not serve a converted cart as the live basket (guest token)', async () => {
    vi.spyOn(cartRepo, 'findCartByToken').mockResolvedValue(convertedCart);
    const res = await cartService.getCart('token-of-a-cart-that-became-an-order');
    expect(res.id).toBeNull();
    expect(res.lines).toHaveLength(0);
    expect(res.itemCount).toBe(0);
  });

  it("falls back to the signed-in customer's open cart, never the converted one", async () => {
    vi.spyOn(cartRepo, 'findCartByToken').mockResolvedValue(convertedCart);
    const open = vi.spyOn(cartRepo, 'findOpenCartByCustomer').mockResolvedValue(null);
    const res = await cartService.getCart('token-of-a-cart-that-became-an-order', convertedCart.customerId);
    expect(open).toHaveBeenCalledWith(convertedCart.customerId);
    expect(res.id).toBeNull();
    expect(res.lines).toHaveLength(0);
  });
});
