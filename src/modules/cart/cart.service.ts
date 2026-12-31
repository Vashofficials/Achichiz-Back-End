/**
 * Cart business rules.
 *
 * Two invariants hold everywhere in this file:
 *
 *  1. **Money is recomputed, never stored-and-trusted.** Every read re-prices the
 *     cart from live `product_variants` / `add_ons` rows through
 *     `checkout.pricing.ts`. `cart_lines.unit_price_paise` exists only so the
 *     response can say `priceChanged: true` — it is never an input to a total.
 *  2. **A coupon on a cart is a wish, not a fact.** It is re-validated on every
 *     read, and silently dropped (with a warning) when it stops applying, which
 *     is exactly the case the storefront gets wrong today: it checks
 *     `subtotal >= coupon.min` once, at apply time, and never again
 *     (`store/src/lib/store.ts:100-108`).
 *
 * Guest carts are keyed by an opaque token; a customer cart is the same row with
 * `customer_id` set. `mergeCart` is the login hand-off.
 */

import { randomBytes, createHash } from 'node:crypto';
import { NotFoundError, UnprocessableError, ValidationError } from '../../lib/errors.js';
import {
  PERSONALISATION_LIMITS,
  priceCart,
  type CouponRow,
  type DeliveryType,
  type PaymentMethod,
  type PriceBreakdown,
  type PricedLineInput,
  type ShippingConfig,
} from '../checkout/checkout.pricing.js';
import { db } from '../../config/db.js';
import { env } from '../../config/env.js';
import { getDeliveryPricing, type DeliveryPricing } from '../admin-settings/admin-settings.service.js';
import * as hampers from '../hamper/hamper.service.js';
import { plural, type HamperEvaluation, type HamperSelection } from '../hamper/hamper.rules.js';
import * as repo from './cart.repository.js';
import type { CartResponse, CartLineResponse } from './cart.schemas.js';

const MAX_LINE_QUANTITY = 99;

/* --------------------------------------------------------- pure utilities */

/** 32 URL-safe characters of CSPRNG. Unguessable, and it is the only handle a guest has. */
export const newCartToken = (): string => randomBytes(24).toString('base64url');

/**
 * The dedupe key. Two adds of the same variant with the same add-ons and the
 * same personalisation are one line with quantity 2; change any of the three and
 * it is a different line. Deterministic and order-insensitive, so `{a,b}` and
 * `{b,a}` collapse.
 */
export function lineKeyFor(input: {
  variantId: string;
  addOns: readonly { addOnId: string; inputText?: string | null }[];
  personalisation?: Record<string, string> | null;
}): string {
  const addOnPart = input.addOns
    .map((a) => `${a.addOnId}:${a.inputText ?? ''}`)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .join(',');
  const personalisationPart = Object.entries(input.personalisation ?? {})
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('|');
  return createHash('sha256')
    .update(`${input.variantId}\x00${addOnPart}\x00${personalisationPart}`)
    .digest('hex')
    .slice(0, 32);
}

/**
 * The 24/180/240 limits the PDP and checkout enforce with an HTML `maxlength`
 * (`products.$handle.tsx:200,206`, `checkout.tsx:190`) — re-enforced here, where a
 * direct API call cannot skip them. This text gets physically engraved.
 */
export function personalisationLimitFor(key: string): number {
  const normalised = key.toLowerCase().replace(/[^a-z]/g, '');
  if (normalised === 'name') return PERSONALISATION_LIMITS.name;
  if (normalised === 'message') return PERSONALISATION_LIMITS.message;
  if (normalised === 'giftmessage') return PERSONALISATION_LIMITS.giftMessage;
  return PERSONALISATION_LIMITS.default;
}

export function assertPersonalisationWithinLimits(
  personalisation: Record<string, string> | null | undefined,
): void {
  if (!personalisation) return;
  const issues = Object.entries(personalisation)
    .filter(([key, value]) => value.length > personalisationLimitFor(key))
    .map(([key, value]) => ({
      path: `personalisation.${key}`,
      code: 'too_big',
      message: `“${key}” is limited to ${personalisationLimitFor(key)} characters; ${value.length} were sent.`,
    }));
  if (issues.length > 0) {
    throw new ValidationError(`Personalisation text is too long.`, { issues });
  }
}

/* ---------------------------------------------------------- cart resolution */

export async function requireCartByToken(token: string | undefined): Promise<repo.CartRow> {
  if (!token) throw new NotFoundError('Cart');
  const cart = await repo.findCartByToken(token);
  if (!cart) throw new NotFoundError('Cart');
  return cart;
}

async function resolveOrCreateCart(token: string | undefined, customerId?: string | null): Promise<repo.CartRow> {
  if (token) {
    const found = await repo.findCartByToken(token);
    if (found && found.stage === 'cart') {
      if (customerId && !found.customerId) {
        await repo.updateCart(found.id, { customerId });
        return (await repo.findCartById(found.id)) ?? found;
      }
      return found;
    }
  }
  if (customerId) {
    const existing = await repo.findOpenCartByCustomer(customerId);
    if (existing && existing.stage === 'cart') return existing;
  }
  return repo.createCart({ anonToken: newCartToken(), customerId: customerId ?? undefined });
}

/**
 * The cart a signed-in customer is checking out, and the ownership check that
 * goes with it.
 *
 * A token that belongs to somebody else is a 404, not a 403 — confirming that a
 * cart exists is itself a leak. A token with no owner is adopted here, which is
 * what makes "fill a basket as a guest, then sign in at checkout" work without a
 * separate merge call.
 *
 * Exported for `checkout.service`: cross-module traffic goes service→service, so
 * the cart's ownership rule stays in one place.
 */
export async function resolveOwnedCart(
  customerId: string,
  token: string | undefined,
  /**
   * Buy Now: the token names a one-off cart holding only the product being bought. It is
   * checked out as it stands and never merged, so the shopper's own cart is left alone.
   */
  opts: { buyNow?: boolean } = {},
): Promise<repo.CartRow> {
  let cart: repo.CartRow | null = null;
  if (opts.buyNow && !token) throw new UnprocessableError('Your cart is empty.', 'cart_empty');
  if (token) {
    const found = await repo.findCartByToken(token);
    if (!found) throw new NotFoundError('Cart');
    if (found.customerId && found.customerId !== customerId) throw new NotFoundError('Cart');
    assertOpen(found);
    if (opts.buyNow) {
      cart = found;
    } else if (!found.customerId) {
      const existing = await repo.findOpenCartByCustomer(customerId);
      if (existing && existing.id !== found.id) {
        await mergeCart(customerId, token);
        cart = await repo.findOpenCartByCustomer(customerId);
      } else {
        await repo.updateCart(found.id, { customerId });
        cart = (await repo.findCartById(found.id)) ?? found;
      }
    } else {
      cart = found;
    }
  } else {
    const own = await repo.findOpenCartByCustomer(customerId);
    if (!own) {
      throw new UnprocessableError('Your cart is empty.', 'cart_empty');
    }
    assertOpen(own);
    cart = own;
  }

  if (!cart) {
    throw new UnprocessableError('Your cart is empty.', 'cart_empty');
  }

  // Purge any discontinued / unsellable lines so checkout is never blocked by dead items.
  // A built hamper is never purged: the shopper put it together by hand, so checkout says
  // what is wrong with it and lets them fix it instead of throwing it away.
  const [lines, hamperLines] = await Promise.all([
    repo.findPricingLines(cart.id),
    repo.findHamperLines(cart.id),
  ]);
  const dead = lines.filter((l) => !l.sellable);
  if (dead.length > 0) {
    for (const d of dead) {
      await repo.deleteLine(d.id);
    }
    await repo.touchCart(cart.id);
  }

  const remaining = lines.length - dead.length + hamperLines.length;
  if (remaining <= 0) {
    throw new UnprocessableError('Your cart is empty.', 'cart_empty');
  }

  return cart;
}

function assertOpen(cart: repo.CartRow): void {
  if (cart.stage === 'converted') {
    throw new UnprocessableError(
      'This cart has already been turned into an order. Start a new one.',
      'cart_already_converted',
    );
  }
}

/* -------------------------------------------------------------- pricing */

/** The box, its live options and what the rules say about the shopper's choice. */
export type CartHamperState = { def: hampers.HamperDefinition; evaluation: HamperEvaluation };

export type CartLineState = repo.CartPricingLineRow & { hamper: CartHamperState | null };

export type CartState = {
  cart: repo.CartRow;
  lines: CartLineState[];
  addOnsByLine: Map<string, repo.CartLineAddOnRow[]>;
  coupon: repo.CouponRowWithScope | null;
  breakdown: PriceBreakdown;
  warnings: string[];
};

export type PricingContext = {
  customerId?: string | null;
  deliveryType?: DeliveryType;
  paymentMethod?: PaymentMethod;
  isInterstate?: boolean;
  /** `delivery_zones.base_fee_paise` once a destination is known. */
  zoneBaseFeePaise?: number | null;
  /**
   * Delivery prices from app_settings. Loaded here when the caller has none, so
   * the cart and the checkout can never quote delivery from different rules.
   */
  deliveryPricing?: DeliveryPricing;
  /** Overrides the coupon stored on the cart. Empty string means "no coupon". */
  couponCodeOverride?: string | undefined;
};

/** For pricing where delivery does not matter: an empty cart, or testing a coupon. */
const NO_DELIVERY: DeliveryPricing = {
  surcharges: { standard: 0 },
  freeThresholdPaise: null,
  enabledTypes: ['standard'],
};

const shippingConfig = (
  zoneBaseFeePaise: number | null,
  delivery: DeliveryPricing,
): ShippingConfig => ({
  freeThresholdPaise: delivery.freeThresholdPaise,
  flatFeePaise: env.SHIPPING_FEE_PAISE,
  zoneBaseFeePaise,
  surcharges: delivery.surcharges,
});

/** `add_ons.price_paise` is per unit; the engine expects the per-unit sum. */
const addOnsPaiseFor = (rows: readonly repo.CartLineAddOnRow[]): number =>
  rows.reduce((total, row) => total + (row.active ? row.pricePaise : 0), 0);

export function toPricingLines(
  lines: readonly repo.CartPricingLineRow[],
  addOnsByLine: ReadonlyMap<string, repo.CartLineAddOnRow[]>,
): PricedLineInput[] {
  return lines.map((line) => ({
    lineId: line.id,
    variantId: line.variantId,
    productId: line.productId,
    collectionIds: line.collectionIds,
    quantity: line.quantity,
    unitPricePaise: line.unitPricePaise,
    addOnsPaise: addOnsPaiseFor(addOnsByLine.get(line.id) ?? []),
    gstRateBp: line.gstRateBp,
    cessRateBp: line.cessRateBp,
  }));
}

export const toEngineCoupon = (row: repo.CouponRowWithScope): CouponRow => ({
  id: row.id,
  code: row.code,
  discountType: row.discountType,
  discountBp: row.discountBp,
  discountPaise: row.discountPaise,
  maxDiscountPaise: row.maxDiscountPaise,
  minOrderPaise: row.minOrderPaise,
  bogoBuyQty: row.bogoBuyQty,
  bogoGetQty: row.bogoGetQty,
  freeGiftVariantId: row.freeGiftVariantId,
  appliesTo: row.appliesTo,
  scopeProductIds: row.scopeProductIds,
  scopeCollectionIds: row.scopeCollectionIds,
  excludedProductIds: row.excludedProductIds,
  excludedCollectionIds: row.excludedCollectionIds,
});

/**
 * Everything about a coupon that is NOT arithmetic: is it live, is it in its
 * window, has it been exhausted globally or by this customer. The arithmetic —
 * minimum order value, scope, caps — belongs to `evaluateCoupon` and stays there.
 *
 * Throws with a stable `code` so the frontend can switch on it rather than
 * pattern-matching English.
 */
export async function assertCouponRedeemable(
  row: repo.CouponRowWithScope,
  customerId: string | null | undefined,
  now = new Date(),
): Promise<void> {
  if (row.status !== 'active') {
    throw new UnprocessableError(`Coupon ${row.code} is not currently active.`, 'coupon_not_active');
  }
  if (now < row.startsAt) {
    throw new UnprocessableError(`Coupon ${row.code} is not valid yet.`, 'coupon_not_started');
  }
  if (row.endsAt && now >= row.endsAt) {
    throw new UnprocessableError(`Coupon ${row.code} has expired.`, 'coupon_expired');
  }
  if (row.maxRedemptions !== null && row.redemptionCount >= row.maxRedemptions) {
    throw new UnprocessableError(`Coupon ${row.code} has been fully redeemed.`, 'coupon_exhausted');
  }
  if (customerId) {
    const used = await repo.countCustomerRedemptions(row.id, customerId);
    if (used >= row.maxRedemptionsPerCustomer) {
      throw new UnprocessableError(
        `You have already used coupon ${row.code} the maximum number of times.`,
        'coupon_customer_limit',
      );
    }
  }
}

/**
 * Built hampers as cart lines.
 *
 * Re-evaluated from the live box and its live options on every read, exactly as
 * a product line is re-priced from its live variant. `sellable: false` means the
 * hamper has to be changed before it can be ordered; running short of one item
 * shows up as `availableQty` instead, the same way it does for a product.
 */
async function loadHamperLines(cartId: string): Promise<CartLineState[]> {
  const rows = await repo.findHamperLines(cartId);
  if (rows.length === 0) return [];
  const defs = await hampers.loadDefinitions(rows.map((r) => r.templateId));

  return rows.flatMap((row) => {
    const def = defs.get(row.templateId);
    // `builder_template_id` is a foreign key, so the box is always there.
    if (!def) return [];
    const evaluation = hampers.evaluate(def, hampers.readStoredConfig(row.config), row.quantity);
    return [
      {
        id: row.id,
        lineKey: row.lineKey,
        variantId: null,
        productId: null,
        productHandle: null,
        title: hampers.hamperTitle(def.box.name),
        variantLabel: plural(evaluation.itemCount, 'item'),
        sku: hampers.hamperSku(def.box.handle),
        imageUrl: def.box.imageUrl,
        quantity: row.quantity,
        unitPricePaise: evaluation.unitPricePaise,
        snapshotUnitPricePaise: row.snapshotUnitPricePaise,
        personalisation: row.personalisation,
        hsnCode: evaluation.hsnCode,
        gstRateBp: evaluation.gstRateBp,
        cessRateBp: evaluation.cessRateBp,
        collectionIds: [],
        availableQty: evaluation.availableQty,
        sellable: evaluation.issues.every((i) => i.code === 'hamper_item_out_of_stock'),
        createdAt: row.createdAt,
        hamper: { def, evaluation },
      },
    ];
  });
}

async function loadLines(cartId: string): Promise<CartLineState[]> {
  const [products, built] = await Promise.all([repo.findPricingLines(cartId), loadHamperLines(cartId)]);
  return [...products.map((line) => ({ ...line, hamper: null })), ...built].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1),
  );
}

/**
 * Prices the cart, degrading gracefully.
 *
 * A coupon that no longer applies must not make `GET /v1/cart` return a 422 —
 * the shopper would see an empty page instead of their basket. It is dropped and
 * reported in `warnings`. At checkout the same failure IS fatal, and
 * `applyCoupon` throws, because there the shopper explicitly asked for it.
 */
export async function loadCartState(
  cart: repo.CartRow,
  ctx: PricingContext = {},
): Promise<CartState> {
  const lines = await loadLines(cart.id);
  const addOnRows = await repo.findLineAddOns(lines.map((l) => l.id));

  const addOnsByLine = new Map<string, repo.CartLineAddOnRow[]>();
  for (const row of addOnRows) {
    const bucket = addOnsByLine.get(row.cartLineId);
    if (bucket) bucket.push(row);
    else addOnsByLine.set(row.cartLineId, [row]);
  }

  const warnings: string[] = [];
  for (const line of lines) {
    const hamperIssues = line.hamper?.evaluation.issues ?? [];
    if (hamperIssues.length > 0) warnings.push(...hamperIssues.map((i) => i.message));
    else if (!line.sellable) warnings.push(`“${line.title}” is no longer available and cannot be ordered.`);
    else if (line.availableQty < line.quantity) {
      warnings.push(
        `Only ${Math.max(0, line.availableQty)} of “${line.title}” remain; you have ${line.quantity} in your cart.`,
      );
    }
    if (line.unitPricePaise !== line.snapshotUnitPricePaise) {
      warnings.push(`The price of “${line.title}” has changed since you added it.`);
    }
  }

  const requestedCode =
    ctx.couponCodeOverride === undefined ? cart.couponCode : ctx.couponCodeOverride || null;

  let coupon: repo.CouponRowWithScope | null = null;
  if (requestedCode) {
    const row = await repo.findCouponByCode(requestedCode);
    if (!row) {
      warnings.push(`Coupon ${requestedCode.toUpperCase()} is no longer valid and was removed.`);
    } else {
      try {
        await assertCouponRedeemable(row, ctx.customerId);
        coupon = row;
      } catch (err) {
        warnings.push(err instanceof Error ? err.message : `Coupon ${row.code} could not be applied.`);
      }
    }
  }

  const pricingLines = toPricingLines(lines, addOnsByLine);
  const customerOrderCount = ctx.customerId ? await repo.countCustomerOrders(ctx.customerId) : 0;
  const deliveryPricing = ctx.deliveryPricing ?? (await getDeliveryPricing());

  const input = {
    lines: pricingLines,
    deliveryType: ctx.deliveryType ?? ('standard'),
    paymentMethod: ctx.paymentMethod ?? ('upi'),
    shipping: shippingConfig(ctx.zoneBaseFeePaise ?? null, deliveryPricing),
    isInterstate: ctx.isInterstate ?? false,
    customerOrderCount,
  };

  let breakdown: PriceBreakdown;
  try {
    breakdown = priceCart({ ...input, coupon: coupon ? toEngineCoupon(coupon) : null });
  } catch (err) {
    if (!(err instanceof UnprocessableError) || coupon === null) throw err;
    warnings.push(err.message);
    coupon = null;
    breakdown = priceCart({ ...input, coupon: null });
  }

  return { cart, lines, addOnsByLine, coupon, breakdown, warnings };
}

/* -------------------------------------------------------------- responses */

export function toCartResponse(state: CartState): CartResponse {
  const byLineId = new Map(state.breakdown.lines.map((l) => [l.lineId, l]));

  const lines: CartLineResponse[] = state.lines.map((line) => {
    const addOns = state.addOnsByLine.get(line.id) ?? [];
    const priced = byLineId.get(line.id);
    return {
      id: line.id,
      lineKey: line.lineKey,
      variantId: line.variantId,
      productId: line.productId,
      productHandle: line.productHandle,
      title: line.title,
      variantLabel: line.variantLabel,
      sku: line.sku,
      imageUrl: line.imageUrl,
      quantity: line.quantity,
      unitPricePaise: line.unitPricePaise,
      addOns: addOns.map((a) => ({
        addOnId: a.addOnId,
        code: a.code,
        name: a.name,
        pricePaise: a.pricePaise,
        inputText: a.inputText,
      })),
      addOnsPaise: addOnsPaiseFor(addOns),
      personalisation: line.personalisation,
      lineTotalPaise: priced?.lineTotalPaise ?? 0,
      availableQty: Math.max(0, line.availableQty),
      inStock: line.sellable && line.availableQty >= line.quantity,
      hamper: line.hamper ? hampers.toCartHamper(line.hamper.def, line.hamper.evaluation) : null,
      priceChanged: line.unitPricePaise !== line.snapshotUnitPricePaise,
    };
  });

  return {
    id: state.cart.id,
    token: state.cart.anonToken,
    stage: state.cart.stage,
    couponCode: state.coupon?.code ?? null,
    lines,
    totals: state.breakdown,
    itemCount: state.breakdown.itemCount,
    hasUnavailableLines: lines.some((l) => !l.inStock),
    buyNowCheckout: true,
    updatedAt: state.cart.updatedAt.toISOString(),
  };
}

/** The shape returned before a cart row exists. Everything zero, nothing invented. */
function emptyCartResponse(): CartResponse {
  const breakdown = priceCart({
    lines: [],
    coupon: null,
    deliveryType: 'standard',
    paymentMethod: 'upi',
    shipping: shippingConfig(null, NO_DELIVERY),
    isInterstate: false,
    customerOrderCount: 0,
  });
  return {
    id: null,
    token: null,
    stage: 'cart',
    couponCode: null,
    lines: [],
    totals: breakdown,
    itemCount: 0,
    hasUnavailableLines: false,
    buyNowCheckout: true,
    updatedAt: new Date().toISOString(),
  };
}

/* ---------------------------------------------------------------- reads */

export async function getCart(token: string | undefined, customerId?: string | null): Promise<CartResponse> {
  let cart: repo.CartRow | null = null;
  if (token) {
    cart = await repo.findCartByToken(token);
    // A converted cart is an order now (ACH-P2-018). Serving it here kept the
    // ordered items in the basket after a COD checkout, and "Place order" on it
    // then failed with cart_already_converted. Fall through to the customer's
    // live cart, or the empty basket.
    if (cart?.stage === 'converted') cart = null;
  }
  if (!cart && customerId) {
    cart = await repo.findOpenCartByCustomer(customerId);
  }
  if (!cart) return emptyCartResponse();
  return toCartResponse(await loadCartState(cart, { customerId }));
}

/* --------------------------------------------------------------- writes */

/** The shopper reads this message, so the id goes to the log and not to the page. */
const variantGone = (variantId: string): NotFoundError =>
  new NotFoundError('Variant', undefined, {
    message: 'This product is no longer available.',
    context: { variantId },
  });

export async function addLine(
  token: string | undefined,
  body: {
    variantId: string;
    quantity: number;
    addOns: { addOnId: string; inputText?: string | undefined }[];
    personalisation?: Record<string, string> | undefined;
  },
  customerId?: string | null,
): Promise<CartResponse> {
  assertPersonalisationWithinLimits(body.personalisation);

  const variant = await repo.findVariantForAdd(body.variantId);
  if (!variant || !variant.sellable) throw variantGone(body.variantId);

  if (body.personalisation && Object.keys(body.personalisation).length > 0 && !variant.isPersonalisable) {
    throw new UnprocessableError(
      `“${variant.title}” does not accept personalisation.`,
      'personalisation_not_offered',
    );
  }

  const requestedAddOnIds = body.addOns.map((a) => a.addOnId);
  const addOnRows = await repo.findAddOnsByIds(requestedAddOnIds);
  if (addOnRows.length !== new Set(requestedAddOnIds).size) {
    throw new UnprocessableError('One or more add-ons are unavailable.', 'add_on_unavailable');
  }
  const addOnById = new Map(addOnRows.map((r) => [r.id, r]));

  for (const requested of body.addOns) {
    const addOn = addOnById.get(requested.addOnId);
    if (!addOn) continue;
    if (addOn.requiresInput && !requested.inputText?.trim()) {
      throw new UnprocessableError(`“${addOn.name}” needs some text.`, 'add_on_input_required');
    }
    const limit = addOn.inputCharLimit;
    if (limit !== null && (requested.inputText?.length ?? 0) > limit) {
      throw new UnprocessableError(
        `“${addOn.name}” is limited to ${limit} characters.`,
        'add_on_input_too_long',
      );
    }
  }

  const cart = await resolveOrCreateCart(token, customerId);
  assertOpen(cart);

  const lineKey = lineKeyFor({
    variantId: variant.variantId,
    addOns: body.addOns.map((a) => ({ addOnId: a.addOnId, inputText: a.inputText ?? null })),
    personalisation: body.personalisation ?? null,
  });

  const existing = await repo.findLineByKey(cart.id, lineKey);
  const desired = Math.min(MAX_LINE_QUANTITY, (existing?.quantity ?? 0) + body.quantity);

  // Availability is checked, not reserved. Stock is held inside the order
  // transaction (03_schema.md §4.1); holding it at add-to-cart would let an
  // abandoned browser tab starve the catalogue.
  if (variant.availableQty < desired) {
    throw new UnprocessableError(
      variant.availableQty <= 0
        ? `“${variant.title}” is out of stock.`
        : `Only ${variant.availableQty} of “${variant.title}” are available.`,
      'insufficient_stock',
      { context: { variantId: variant.variantId, availableQty: variant.availableQty, requested: desired } },
    );
  }

  if (existing) {
    await repo.setLineQuantity(existing.id, desired);
  } else {
    const lineId = await repo.insertLine({
      cartId: cart.id,
      variantId: variant.variantId,
      quantity: desired,
      unitPricePaise: variant.pricePaise,
      lineKey,
      personalisation: body.personalisation ?? null,
    });
    await repo.insertLineAddOns(
      lineId,
      body.addOns.map((a) => ({
        addOnId: a.addOnId,
        pricePaise: addOnById.get(a.addOnId)?.pricePaise ?? 0,
        inputText: a.inputText ?? null,
      })),
    );
  }

  await repo.touchCart(cart.id);
  const fresh = await repo.findCartById(cart.id);
  return toCartResponse(await loadCartState(fresh ?? cart, { customerId }));
}

/* --------------------------------------------------- build your own hamper */

type HamperInput = {
  templateId: string;
  selections: readonly HamperSelection[];
  personalisation?: Record<string, string> | undefined;
};

/** Empty card fields are dropped, so a blank name and no name are the same hamper. */
const cardTextOf = (personalisation: Record<string, string> | undefined): Record<string, string> | null => {
  const filled = Object.entries(personalisation ?? {})
    .map(([k, v]) => [k, v.trim()] as const)
    .filter(([, v]) => v !== '');
  return filled.length > 0 ? Object.fromEntries(filled) : null;
};

async function hamperLineValues(input: HamperInput, quantity: number): Promise<repo.HamperLineValues> {
  const personalisation = cardTextOf(input.personalisation);
  assertPersonalisationWithinLimits(personalisation);
  const { evaluation } = await hampers.requireValidHamper(input.templateId, input.selections, quantity);
  return {
    builderTemplateId: input.templateId,
    builderConfig: hampers.toStoredConfig(evaluation),
    quantity,
    unitPricePaise: evaluation.unitPricePaise,
    lineKey: hampers.hamperLineKey(input.templateId, input.selections, personalisation),
    personalisation,
  };
}

export async function addHamper(
  token: string | undefined,
  body: HamperInput & { quantity: number },
  customerId?: string | null,
): Promise<CartResponse> {
  // Checked before a cart is created, so a refused hamper leaves nothing behind.
  const values = await hamperLineValues(body, body.quantity);

  const cart = await resolveOrCreateCart(token, customerId);
  assertOpen(cart);

  const existing = await repo.findLineByKey(cart.id, values.lineKey);
  if (existing) {
    const desired = Math.min(MAX_LINE_QUANTITY, existing.quantity + body.quantity);
    await hampers.requireValidHamper(body.templateId, body.selections, desired);
  }
  await repo.upsertHamperLine(cart.id, values, MAX_LINE_QUANTITY);

  await repo.touchCart(cart.id);
  const fresh = await repo.findCartById(cart.id);
  return toCartResponse(await loadCartState(fresh ?? cart, { customerId }));
}

export async function replaceHamper(
  token: string | undefined,
  lineId: string,
  body: HamperInput & { quantity?: number | undefined },
  customerId?: string | null,
): Promise<CartResponse> {
  const cart = await requireCartByToken(token);
  assertOpen(cart);

  const line = await repo.findLineInCart(cart.id, lineId);
  if (!line?.builderTemplateId) {
    throw new NotFoundError('Cart line', undefined, {
      message: 'This hamper is no longer in your cart.',
      context: { lineId },
    });
  }

  const quantity = body.quantity ?? line.quantity;
  const values = await hamperLineValues(body, quantity);

  // Edited into something that is already in the cart: fold the two together.
  const twin = await repo.findLineByKey(cart.id, values.lineKey);
  if (twin && twin.id !== line.id) {
    const total = Math.min(MAX_LINE_QUANTITY, twin.quantity + quantity);
    await hampers.requireValidHamper(body.templateId, body.selections, total);
    await db.transaction(async (tx) => {
      await repo.deleteLine(line.id, tx);
      await repo.setLineQuantity(twin.id, total, tx);
    });
  } else {
    await repo.updateHamperLine(line.id, values);
  }

  await repo.touchCart(cart.id);
  const fresh = await repo.findCartById(cart.id);
  return toCartResponse(await loadCartState(fresh ?? cart, { customerId }));
}

export async function updateLine(
  token: string | undefined,
  lineId: string,
  body: { quantity: number; personalisation?: Record<string, string> | undefined },
  customerId?: string | null,
): Promise<CartResponse> {
  const cart = await requireCartByToken(token);
  assertOpen(cart);

  const line = await repo.findLineInCart(cart.id, lineId);
  if (!line) throw new NotFoundError('Cart line', lineId);

  if (body.quantity === 0) {
    await repo.deleteLine(line.id);
    await repo.touchCart(cart.id);
    return toCartResponse(await loadCartState(cart, { customerId }));
  }

  if (line.builderTemplateId) {
    return replaceHamper(
      token,
      line.id,
      {
        templateId: line.builderTemplateId,
        selections: hampers.readStoredConfig(line.builderConfig),
        personalisation: body.personalisation ?? line.personalisation ?? undefined,
        quantity: body.quantity,
      },
      customerId,
    );
  }

  if (body.personalisation !== undefined) {
    assertPersonalisationWithinLimits(body.personalisation);
    const addOnRows = await repo.findLineAddOns([line.id]);
    const nextKey = lineKeyFor({
      variantId: line.variantId ?? '',
      addOns: addOnRows.map((a) => ({ addOnId: a.addOnId, inputText: a.inputText })),
      personalisation: body.personalisation,
    });
    // A different configuration is a different line; if that line already exists
    // the unique (cart_id, line_key) index would reject the update, so say so.
    const clash = await repo.findLineByKey(cart.id, nextKey);
    if (clash && clash.id !== line.id) {
      throw new UnprocessableError(
        'Your cart already has an identical line. Change its quantity instead.',
        'duplicate_cart_line',
      );
    }
    await repo.setLinePersonalisation(line.id, body.personalisation, nextKey);
  }

  if (line.variantId) {
    const variant = await repo.findVariantForAdd(line.variantId);
    if (!variant || !variant.sellable) throw variantGone(line.variantId);
    if (variant.availableQty < body.quantity) {
      throw new UnprocessableError(
        variant.availableQty <= 0
          ? `“${variant.title}” is out of stock.`
          : `Only ${variant.availableQty} of “${variant.title}” are available.`,
        'insufficient_stock',
      );
    }
  }

  await repo.setLineQuantity(line.id, body.quantity);
  await repo.touchCart(cart.id);
  return toCartResponse(await loadCartState(cart, { customerId }));
}

export async function removeLine(
  token: string | undefined,
  lineId: string,
  customerId?: string | null,
): Promise<CartResponse> {
  const cart = await requireCartByToken(token);
  assertOpen(cart);
  const line = await repo.findLineInCart(cart.id, lineId);
  if (!line) throw new NotFoundError('Cart line', lineId);
  await repo.deleteLine(line.id);
  await repo.touchCart(cart.id);
  return toCartResponse(await loadCartState(cart, { customerId }));
}

export async function clearCart(
  token: string | undefined,
  customerId?: string | null,
): Promise<CartResponse> {
  let cart: repo.CartRow | null = null;
  if (token) {
    cart = await repo.findCartByToken(token);
  }
  if (!cart && customerId) {
    cart = await repo.findOpenCartByCustomer(customerId);
  }
  if (!cart) return emptyCartResponse();
  assertOpen(cart);
  await repo.deleteAllLines(cart.id);
  await repo.updateCart(cart.id, { couponCode: null });
  const fresh = await repo.findCartById(cart.id);
  return toCartResponse(await loadCartState(fresh ?? cart, { customerId }));
}

export async function applyCoupon(
  token: string | undefined,
  code: string,
  customerId?: string | null,
): Promise<CartResponse> {
  const cart = await requireCartByToken(token);
  assertOpen(cart);

  const row = await repo.findCouponByCode(code);
  if (!row) throw new UnprocessableError(`Coupon ${code.toUpperCase()} does not exist.`, 'coupon_not_found');

  await assertCouponRedeemable(row, customerId);

  // Prove it is worth something on THIS cart before storing it. `priceCart`
  // throws the specific reason (min not met, nothing eligible, first-order only).
  const state = await loadCartState(cart, { customerId, couponCodeOverride: '' });
  priceCart({
    lines: toPricingLines(state.lines, state.addOnsByLine),
    coupon: toEngineCoupon(row),
    deliveryType: 'standard',
    paymentMethod: 'upi',
    shipping: shippingConfig(null, NO_DELIVERY),
    isInterstate: false,
    customerOrderCount: customerId ? await repo.countCustomerOrders(customerId) : 0,
  });

  await repo.updateCart(cart.id, { couponCode: row.code });
  const fresh = await repo.findCartById(cart.id);
  return toCartResponse(await loadCartState(fresh ?? cart, { customerId }));
}

export async function removeCoupon(
  token: string | undefined,
  customerId?: string | null,
): Promise<CartResponse> {
  const cart = await requireCartByToken(token);
  assertOpen(cart);
  await repo.updateCart(cart.id, { couponCode: null });
  const fresh = await repo.findCartById(cart.id);
  return toCartResponse(await loadCartState(fresh ?? cart, { customerId }));
}

/**
 * Login hand-off.
 *
 * With a guest token: fold the guest lines into the customer's cart, summing
 * quantities on identical configurations, then discard the guest cart. Without
 * one: return (or create) the customer's own cart — which is how a second device
 * obtains a cart handle.
 *
 * Prices are NOT carried over. Every line is re-priced from the catalogue on the
 * next read, which is what the migration note requires.
 */
export async function mergeCart(
  customerId: string,
  guestToken: string | undefined,
): Promise<CartResponse> {
  const existing = await repo.findOpenCartByCustomer(customerId);
  const guest = guestToken ? await repo.findCartByToken(guestToken) : null;

  // Purge any dead lines from existing customer cart
  if (existing) {
    const existingLines = await repo.findPricingLines(existing.id);
    for (const line of existingLines) {
      if (!line.sellable) {
        await repo.deleteLine(line.id);
      }
    }
  }

  if (!guest || guest.stage === 'converted' || guest.id === existing?.id) {
    const cart = existing ?? (await repo.createCart({ anonToken: newCartToken(), customerId }));
    return toCartResponse(await loadCartState(cart, { customerId }));
  }

  if (guest.customerId && guest.customerId !== customerId) {
    throw new NotFoundError('Cart');
  }

  if (!existing) {
    // Purge dead lines from guest cart before adopting
    const guestLines = await repo.findPricingLines(guest.id);
    for (const line of guestLines) {
      if (!line.sellable) {
        await repo.deleteLine(line.id);
      }
    }
    await repo.updateCart(guest.id, { customerId });
    const adopted = await repo.findCartById(guest.id);
    return toCartResponse(await loadCartState(adopted ?? guest, { customerId }));
  }

  const guestLines = await repo.findPricingLines(guest.id);
  for (const line of guestLines) {
    if (!line.sellable) {
      await repo.deleteLine(line.id);
      continue;
    }
    const clash = await repo.findLineByKey(existing.id, line.lineKey);
    if (clash) {
      await repo.setLineQuantity(clash.id, Math.min(MAX_LINE_QUANTITY, clash.quantity + line.quantity));
      await repo.deleteLine(line.id);
    } else {
      await repo.moveLine(line.id, existing.id);
    }
  }

  // Built hampers move across whole, including one that needs changing: it says so in the cart.
  for (const line of await repo.findHamperLines(guest.id)) {
    const clash = await repo.findLineByKey(existing.id, line.lineKey);
    if (clash) {
      await repo.setLineQuantity(clash.id, Math.min(MAX_LINE_QUANTITY, clash.quantity + line.quantity));
      await repo.deleteLine(line.id);
    } else {
      await repo.moveLine(line.id, existing.id);
    }
  }

  if (!existing.couponCode && guest.couponCode) {
    await repo.updateCart(existing.id, { couponCode: guest.couponCode });
  }

  await repo.deleteCart(guest.id);
  await repo.touchCart(existing.id);
  const merged = await repo.findCartById(existing.id);
  return toCartResponse(await loadCartState(merged ?? existing, { customerId }));
}

/**
 * Capture contact info (guest email/mobile) prior to checkout completion.
 * Used for abandoned cart recovery if they drop off before paying.
 */
export async function updateContact(
  token: string | undefined,
  contact: { email?: string; mobile?: string }
): Promise<CartResponse> {
  const cart = await requireCartByToken(token);

  await repo.updateCart(cart.id, {
    email: contact.email ?? cart.email,
    mobile: contact.mobile ?? cart.mobile,
    stage: 'address',
    abandonedAt: new Date(),
    recoveryState: 'not_sent',
  });

  const updated = await repo.findCartById(cart.id);
  return toCartResponse(await loadCartState(updated!));
}

/**
 * Restores an abandoned cart when a user clicks a recovery link.
 */
export async function restoreCart(token: string): Promise<CartResponse> {
  const cart = await requireCartByToken(token);

  await repo.updateCart(cart.id, {
    abandonedAt: null,
    recoveryState: 'recovered',
  });

  const updated = await repo.findCartById(cart.id);
  return toCartResponse(await loadCartState(updated!));
}
