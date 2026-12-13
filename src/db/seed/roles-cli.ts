import { closeDb } from '../../config/db.js';
import { logger } from '../../config/logger.js';
import { seedRoles } from './roles.js';

/**
 * Re-seeds only `roles` and `role_permissions` from `lib/rbac-matrix.ts`.
 *
 *   npm run db:seed:roles                         (source, needs tsx)
 *   node --env-file=.env dist/db/seed/roles-cli.js (built image / PM2 host)
 *
 * Idempotent; safe to run against a live database.
 */
seedRoles()
  .then(async (r) => {
    logger.info(r, 'roles seed complete');
    await closeDb();
    process.exit(0);
  })
  .catch((err: unknown) => {
    logger.fatal({ err }, 'roles seed failed');
    process.exit(1);
  });
