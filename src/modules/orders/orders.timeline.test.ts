import { describe, expect, it } from 'vitest';
import { toCustomerTimeline } from './orders.state.js';

/** ACH-P1-009: staff notes must not reach GET /v1/account/orders/{id}. */
const at = new Date('2026-12-11T10:00:00.000Z');
const ev = (eventType: string, actorKind: string, note: string | null, actorLabel: string | null = null) => ({
  occurredAt: at,
  eventType,
  label: eventType,
  note,
  actorKind,
  actorLabel,
});

describe('toCustomerTimeline', () => {
  const out = toCustomerTimeline([
    ev('order.placed', 'customer', null),
    ev('order.note_added', 'staff', 'Customer sounded unsure; call before dispatch', 'Super Admin'),
    ev('order.packed', 'staff', 'Packed by Ravi, box 3 dented', 'Operations Manager'),
    ev('order.cancelled', 'customer', 'Ordered the wrong colour'),
    ev('shipment.out_for_delivery', 'courier', 'Out for delivery from Lucknow hub', 'Delhivery'),
  ]);

  it('drops internal-note events entirely', () => {
    expect(out.map((e) => e.eventType)).not.toContain('order.note_added');
    expect(JSON.stringify(out)).not.toContain('call before dispatch');
  });

  it('keeps staff status events but withholds their free-text note and staff role label', () => {
    const packed = out.find((e) => e.eventType === 'order.packed');
    expect(packed).toMatchObject({ note: null, actorLabel: null, actorKind: 'staff' });
  });

  it("keeps the customer's own note and courier remarks", () => {
    expect(out.find((e) => e.eventType === 'order.cancelled')?.note).toBe('Ordered the wrong colour');
    expect(out.find((e) => e.eventType === 'shipment.out_for_delivery')).toMatchObject({ note: 'Out for delivery from Lucknow hub', actorLabel: 'Delhivery' });
  });

  it('serialises timestamps as ISO strings and keeps order', () => {
    expect(out[0]?.occurredAt).toBe(at.toISOString());
    expect(out.map((e) => e.eventType)).toEqual(['order.placed', 'order.packed', 'order.cancelled', 'shipment.out_for_delivery']);
  });
});
