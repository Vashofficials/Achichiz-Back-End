import { describe, expect, it } from 'vitest';
import { assertReturnable, type ReturnableLine } from './account.returns.js';

const lines: ReturnableLine[] = [
  { id: 'l1', variantId: 'v1', quantity: 2, claimedQty: 1 },
  { id: 'l2', variantId: 'v2', quantity: 1, claimedQty: 0 },
];
const code = (fn: () => void) => {
  try {
    fn();
    return null;
  } catch (e) {
    return (e as { code?: string; context?: { code?: string } }).code ?? (e as { context?: { code?: string } }).context?.code ?? String(e);
  }
};

describe('assertReturnable (ACH-P2-020)', () => {
  it('accepts a return within what is left on a delivered order', () => {
    expect(code(() => assertReturnable({ status: 'delivered' }, lines, [{ orderLineId: 'l1', quantity: 1 }, { orderLineId: 'l2', quantity: 1 }]))).toBeNull();
  });
  it('refuses an undelivered order', () => {
    expect(code(() => assertReturnable({ status: 'shipped' }, lines, [{ orderLineId: 'l2', quantity: 1 }]))).toBe('order_not_returnable');
  });
  it('refuses a line from another order', () => {
    expect(code(() => assertReturnable({ status: 'delivered' }, lines, [{ orderLineId: 'other', quantity: 1 }]))).toBe('line_not_in_order');
  });
  it('refuses more units than were bought minus those already claimed (5 of 2, 1 claimed)', () => {
    expect(code(() => assertReturnable({ status: 'delivered' }, lines, [{ orderLineId: 'l1', quantity: 5 }]))).toBe('return_quantity_exceeded');
    expect(code(() => assertReturnable({ status: 'delivered' }, lines, [{ orderLineId: 'l1', quantity: 2 }]))).toBe('return_quantity_exceeded');
  });
  it('adds up the same line named twice in one request', () => {
    expect(code(() => assertReturnable({ status: 'delivered' }, lines, [{ orderLineId: 'l2', quantity: 1 }, { orderLineId: 'l2', quantity: 1 }]))).toBe('return_quantity_exceeded');
  });
});
