/**
 * Syncs the delivery zone pincodes array on save.
 */

import { eq } from 'drizzle-orm';
import { db } from '../../config/db.js';
import { deliveryZonePincodes, deliveryZones } from '../../db/schema/index.js';
import { ValidationError } from '../../lib/errors.js';

/** The most PIN codes one range may cover: a whole three-digit sorting district. */
const MAX_RANGE = 1000;

/**
 * Six-digit PIN codes, with ranges such as `226001-226031` written out.
 *
 * A mistyped entry is refused. Dropping it silently would leave customers there unable to
 * order, with nothing in the admin to show why.
 */
export function expandPincodes(text: string): string[] {
  const out = new Set<string>();
  const bad: string[] = [];
  for (const entry of text.replace(/\s*[-–]\s*/g, '-').split(/[\s,;]+/).filter(Boolean)) {
    const match = /^([1-9]\d{5})(?:-([1-9]\d{5}))?$/.exec(entry);
    const from = Number(match?.[1]);
    const to = Number(match?.[2] ?? match?.[1]);
    if (!match || to < from || to - from >= MAX_RANGE) {
      bad.push(entry);
      continue;
    }
    for (let pin = from; pin <= to; pin++) out.add(String(pin));
  }
  if (bad.length > 0) {
    throw new ValidationError('Some PIN codes are not valid.', {
      issues: [
        {
          path: 'pincodes',
          code: 'custom',
          message: `Check ${bad.slice(0, 5).join(', ')}. Use 6 digits, or a range such as 226001-226031.`,
        },
      ],
    });
  }
  return [...out];
}

/** The PIN codes in a create or update body, or undefined when it does not mention them. */
function pincodesOf(body: Record<string, unknown>): string[] | undefined {
  const raw = body.pincodes;
  if (Array.isArray(raw)) return expandPincodes(raw.join(','));
  // An empty box has never cleared a zone, and still does not.
  return typeof raw === 'string' && raw.trim() ? expandPincodes(raw) : undefined;
}

/** Refuse a mistyped PIN code before the zone itself is saved. */
export const checkDeliveryZonePincodes = (body: Record<string, unknown>): void => {
  pincodesOf(body);
};

export async function syncDeliveryZonePincodes(id: string, body: Record<string, unknown>): Promise<void> {
  const validPincodes = pincodesOf(body);
  if (validPincodes === undefined) return;

  // Lookup the zone's city and stateCode so pincodes inherit them
  const [zone] = await db
    .select({ city: deliveryZones.city, stateCode: deliveryZones.stateCode })
    .from(deliveryZones)
    .where(eq(deliveryZones.id, id))
    .limit(1);

  await db.transaction(async (tx) => {
    await tx.delete(deliveryZonePincodes).where(eq(deliveryZonePincodes.zoneId, id));

    for (const pincode of validPincodes) {
      await tx
        .insert(deliveryZonePincodes)
        .values({
          zoneId: id,
          pincode,
          city: zone?.city ?? 'Lucknow',
          stateCode: zone?.stateCode ?? '09',
          isServiceable: true,
          codAllowed: true,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: deliveryZonePincodes.pincode,
          set: {
            zoneId: id,
            city: zone?.city ?? 'Lucknow',
            stateCode: zone?.stateCode ?? '09',
            isServiceable: true,
            codAllowed: true,
            updatedAt: new Date(),
          },
        });
    }
  });
}
