/**
 * Return / exchange eligibility (ACH-P2-020).
 *
 * `POST /v1/account/orders/{id}/returns` and `/exchanges` stored whatever lines
 * and quantities the request named: returns on undelivered orders, lines from
 * another order, and more units than were bought (5 of 2) were all accepted and
 * reached the admin Returns queue as refundable work. These rules are the
 * minimum the order itself implies; the return WINDOW is a pending business
 * decision (ACH-P2-014) and is deliberately not enforced here.
 */
import { UnprocessableError } from '../../lib/errors.js';

export type ReturnableLine = {
  id: string;
  variantId: string | null;
  quantity: number;
  /** Units already named by this order's returns that were not rejected. */
  claimedQty: number;
};

export function assertReturnable(
  order: { status: string },
  lines: readonly ReturnableLine[],
  requested: readonly { orderLineId: string; quantity: number }[],
): void {
  if (order.status !== 'delivered') {
    throw new UnprocessableError('Items can be returned or exchanged once the order has been delivered.', 'order_not_returnable');
  }
  const byId = new Map(lines.map((l) => [l.id, l]));
  const asked = new Map<string, number>();
  for (const r of requested) {
    if (!byId.has(r.orderLineId)) {
      throw new UnprocessableError('One of the items is not part of this order.', 'line_not_in_order');
    }
    asked.set(r.orderLineId, (asked.get(r.orderLineId) ?? 0) + r.quantity);
  }
  for (const [lineId, qty] of asked) {
    const line = byId.get(lineId)!;
    const left = line.quantity - line.claimedQty;
    if (qty > left) {
      throw new UnprocessableError(
        left > 0
          ? `Only ${left} of this item can still be returned.`
          : 'This item has already been returned in full.',
        'return_quantity_exceeded',
      );
    }
  }
}
