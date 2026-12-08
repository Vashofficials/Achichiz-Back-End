/**
 * Password-less, 2FA-less staff sign-in is a full authentication bypass, so it must be
 * impossible to reach by accident [ACH-P1-003].
 *
 * Previously the only guard was `NODE_ENV !== 'production'`. A laptop whose `.env`
 * points at the production database with NODE_ENV flipped to "development" (or any
 * staging box on shared data) would hand out super-admin sessions to anyone who can
 * reach the port. Now all three must hold:
 *   1. NODE_ENV is exactly "development" (not "test", not "production"),
 *   2. ADMIN_DEV_LOGIN=enabled is set explicitly,
 *   3. the database is on this machine.
 *
 * Pure so it can be unit-tested without a process.
 */
export function devLoginAllowed(cfg: { nodeEnv: string; flag: string | undefined; databaseUrl: string }): boolean {
  const localDb = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(cfg.databaseUrl);
  return cfg.nodeEnv === 'development' && cfg.flag === 'enabled' && localDb;
}
