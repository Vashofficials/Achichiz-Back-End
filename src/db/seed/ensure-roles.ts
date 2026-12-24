import { sql } from 'drizzle-orm';
import { db } from '../../config/db.js';
import { logger } from '../../config/logger.js';
import { roleKey, seedRoles } from './roles.js';

/**
 * Boot-time guard for an unseeded permission table.
 *
 * Staff tokens carry the grants read from `role_permissions` at sign-in. If the
 * roles seed never ran against a database (or its rows were lost), every staff
 * member — Super Admin included — signs in successfully and then gets 403 on
 * every admin endpoint, `/v1/admin/me` included. That is exactly what the live
 * audit on 2026-12-12 observed.
 *
 * The check is narrow on purpose: it only re-seeds when the Super Admin role has
 * NO grants at all, which is never a deliberate operator choice. A role an
 * operator has trimmed by hand is left alone. `seedRoles` is idempotent and runs
 * in one transaction, so two instances racing here converge on the same rows.
 */
export async function ensureRoleGrants(): Promise<'ok' | 'seeded'> {
  const superAdmin = roleKey('Super Admin');
  const result = await db.execute<{ grants: number }>(sql`
    SELECT count(rp.role_id)::int AS grants
    FROM roles r
    LEFT JOIN role_permissions rp ON rp.role_id = r.id
    WHERE r.key = ${superAdmin}
  `);
  const grants = result.rows[0]?.grants ?? 0;
  if (grants > 0) return 'ok';

  logger.warn(
    { role: superAdmin },
    'Super Admin has no grants in role_permissions; re-seeding roles from lib/rbac-matrix.ts',
  );
  await seedRoles();
  return 'seeded';
}
