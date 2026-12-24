import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { db } from '../../config/db.js';
import { returns, returnLines, orders, customers, orderLines } from '../../db/schema/index.js';
import { NotFoundError, UnprocessableError } from '../../lib/errors.js';
import { formatInr } from '../../lib/money.js';
import * as payments from '../payments/payments.service.js';

export async function listReturns(params: {
  page: number;
  perPage: number;
  status?: any;
  q?: string;
}) {
  const { page, perPage, status, q } = params;

  let conditions = [];
  if (status) conditions.push(eq(returns.status, status));
  if (q) {
    conditions.push(or(
      ilike(returns.returnNo, `%${q}%`),
      ilike(orders.orderNo, `%${q}%`)
    )!);
  }

  const offset = (page - 1) * perPage;

  const results = await db
    .select({
      id: returns.id,
      returnNo: returns.returnNo,
      orderId: returns.orderId,
      orderNo: orders.orderNo,
      customerName: customers.fullName,
      reason: returns.reason,
      reasonNote: returns.reasonNote,
      status: returns.status,
      refundMode: returns.refundMode,
      refundPaise: returns.refundPaise,
      restock: returns.restock,
      pickupAwb: returns.pickupAwb,
      requestedAt: returns.requestedAt,
      resolvedAt: returns.resolvedAt,
    })
    .from(returns)
    .leftJoin(orders, eq(returns.orderId, orders.id))
    .leftJoin(customers, eq(returns.customerId, customers.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(returns.requestedAt))
    .limit(perPage)
    .offset(offset);

  const countResult = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(returns)
    .leftJoin(orders, eq(returns.orderId, orders.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined);

  const count = countResult[0]?.count ?? 0;

  const items = await Promise.all(results.map(async (ret) => {
    const lines = await db
      .select({
        id: returnLines.id,
        title: orderLines.titleSnapshot,
        variantLabel: orderLines.variantLabelSnapshot,
        sku: orderLines.skuSnapshot,
        quantity: returnLines.quantity,
        condition: returnLines.condition,
        refundPaise: returnLines.refundPaise,
        orderLineQuantity: orderLines.quantity,
        orderLineGrossPaise: orderLines.grossPaise,
      })
      .from(returnLines)
      .innerJoin(orderLines, eq(returnLines.orderLineId, orderLines.id))
      .where(eq(returnLines.returnId, ret.id));

    return {
      ...ret,
      requestedAt: ret.requestedAt.toISOString(),
      resolvedAt: ret.resolvedAt?.toISOString() ?? null,
      // The same cap refundReturn enforces, so the console can pre-fill it.
      maxRefundablePaise: lines.reduce(
        (sum, l) =>
          sum +
          (l.orderLineQuantity > 0
            ? Math.floor((l.orderLineGrossPaise * l.quantity) / l.orderLineQuantity)
            : 0),
        0,
      ),
      lines: lines.map(({ orderLineQuantity: _q, orderLineGrossPaise: _g, variantLabel, ...l }) => ({
        ...l,
        title: variantLabel ? `${l.title} (${variantLabel})` : l.title,
      })),
    };
  }));

  return {
    items,
    meta: {
      page,
      perPage,
      total: count,
      totalPages: Math.ceil(count / perPage),
    },
  };
}

/**
 * Approve a return request.
 *
 * **State guard:** only `requested` returns can be approved. Without it a
 * rejected or already-refunded return could be flipped back to `approved` and
 * refunded again. The status condition sits in the UPDATE itself, so two
 * concurrent approvals cannot both pass a separate read.
 */
export async function approveReturn(returnId: string, pickupAwb?: string) {
  const [ret] = await db.update(returns).set({
    status: 'approved',
    pickupAwb,
    updatedAt: new Date(),
  }).where(and(eq(returns.id, returnId), eq(returns.status, 'requested'))).returning();
  if (ret) return ret;

  const [existing] = await db
    .select({ status: returns.status })
    .from(returns)
    .where(eq(returns.id, returnId))
    .limit(1);
  if (!existing) throw new NotFoundError('Return');
  throw new UnprocessableError(
    `Return is in '${existing.status}' state and cannot be approved. Only 'requested' returns can be approved.`,
    'return_not_approvable',
  );
}

/**
 * Process a refund for an approved return.
 *
 * **State guard:** Only returns in `approved` status can be refunded. A return
 * that has already been refunded, rejected, or is still in `requested` status
 * is rejected with a 422 — the transition must go through `approveReturn` first.
 *
 * **Gateway integration:** Calls `payments.refundOrder` so the refund is
 * actually issued through the payment gateway (Razorpay), not just recorded
 * locally. The return status is set to `refunded` only after the gateway call
 * returns successfully.
 */
export async function refundReturn(returnId: string, refundPaise: number) {
  // 1. Load the return and verify it exists.
  const [existing] = await db
    .select({ id: returns.id, status: returns.status, orderId: returns.orderId })
    .from(returns)
    .where(eq(returns.id, returnId))
    .limit(1);
  if (!existing) throw new NotFoundError('Return');

  // 2. State guard — only approved returns can be refunded.
  const REFUNDABLE_STATES = ['approved'] as const;
  if (!REFUNDABLE_STATES.includes(existing.status as any)) {
    throw new UnprocessableError(
      `Return is in '${existing.status}' state and cannot be refunded. Only 'approved' returns can be refunded.`,
      'invalid_return_state',
    );
  }

  // 3. Amount cap guard — validate refundPaise against the sum of returned lines' paid value.
  const lines = await db
    .select({
      id: returnLines.id,
      quantity: returnLines.quantity,
      orderLineQuantity: orderLines.quantity,
      orderLineGrossPaise: orderLines.grossPaise,
    })
    .from(returnLines)
    .innerJoin(orderLines, eq(returnLines.orderLineId, orderLines.id))
    .where(eq(returnLines.returnId, returnId));

  if (lines.length > 0) {
    const maxRefundablePaise = lines.reduce((sum, line) => {
      const linePaidValue =
        line.orderLineQuantity > 0
          ? Math.floor((line.orderLineGrossPaise * line.quantity) / line.orderLineQuantity)
          : 0;
      return sum + linePaidValue;
    }, 0);

    if (refundPaise > maxRefundablePaise) {
      throw new UnprocessableError(
        `Refund amount ${formatInr(refundPaise)} exceeds the maximum allowable refund of ${formatInr(maxRefundablePaise)} for the returned items.`,
        'refund_exceeds_max',
      );
    }
  } else {
    // If no line items attached, validate against order's paid/total amount
    const [order] = await db
      .select({ totalPaise: orders.totalPaise, amountPaidPaise: orders.amountPaidPaise })
      .from(orders)
      .where(eq(orders.id, existing.orderId))
      .limit(1);
    const maxRefundable = order ? Math.max(order.amountPaidPaise, order.totalPaise) : 0;
    if (maxRefundable > 0 && refundPaise > maxRefundable) {
      throw new UnprocessableError(
        `Refund amount ${formatInr(refundPaise)} exceeds the order total of ${formatInr(maxRefundable)}.`,
        'refund_exceeds_max',
      );
    }
  }

  // 4. Call the payment gateway through the payments service.
  const gatewayResult = await payments.refundOrder({
    orderId: existing.orderId,
    amountPaise: refundPaise,
    reason: `Return ${returnId}`,
    idempotencyKey: `return-refund-${returnId}`,
  });

  // 5. Mark the return as refunded with the actual refund amount.
  const [ret] = await db.update(returns).set({
    status: 'refunded',
    refundPaise,
    resolvedAt: new Date(),
    updatedAt: new Date(),
  }).where(eq(returns.id, returnId)).returning();
  if (!ret) throw new NotFoundError('Return');

  return { ...ret, gatewayRefundId: gatewayResult.gatewayRefundId };
}

/**
 * Reject a return request.
 *
 * **State guard:** Only returns in `requested` or `approved` status can be
 * rejected. Returns that have already been refunded or rejected are immutable.
 */
export async function rejectReturn(returnId: string, reasonNote: string) {
  // 1. Load and verify state.
  const [existing] = await db
    .select({ id: returns.id, status: returns.status })
    .from(returns)
    .where(eq(returns.id, returnId))
    .limit(1);
  if (!existing) throw new NotFoundError('Return');

  const REJECTABLE_STATES = ['requested', 'approved'] as const;
  if (!REJECTABLE_STATES.includes(existing.status as any)) {
    throw new UnprocessableError(
      `Return is in '${existing.status}' state and cannot be rejected.`,
      'invalid_return_state',
    );
  }

  // `reason_note` holds the customer's own words; replacing it lost them. The
  // staff reason is appended under a label until returns get a staff-note column.
  const staffNote = `Rejected by Achichiz: ${reasonNote}`;
  const [ret] = await db.update(returns).set({
    status: 'rejected',
    reasonNote: sql`CASE WHEN ${returns.reasonNote} IS NULL OR ${returns.reasonNote} = '' THEN ${staffNote} ELSE ${returns.reasonNote} || E'\n\n' || ${staffNote} END`,
    resolvedAt: new Date(),
    updatedAt: new Date(),
  }).where(eq(returns.id, returnId)).returning();
  if (!ret) throw new NotFoundError('Return');
  return ret;
}
