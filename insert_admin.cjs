/**
 * Bootstrap a super_admin staff account.
 *
 * Usage (credentials come from the environment, never from this file):
 *   STAFF_EMAIL=you@company.com STAFF_PASSWORD='long-unique-pass' \
 *     node insert_admin.cjs [path/to/env-file]
 *
 * Safety:
 *  - No email or password is hardcoded. A previous version of this file shipped a
 *    fixed super-admin login in git (ACH-P1-002); any account created with it must
 *    be disabled or have its password rotated.
 *  - Refuses any non-local database unless ALLOW_REMOTE_DB=yes is set explicitly,
 *    so running it from a laptop whose .env points at production cannot silently
 *    create a super admin there.
 */
const { Pool } = require('pg');
const fs = require('fs');

const envFile = process.argv[2] || '.env';
const fromFile = fs.existsSync(envFile)
  ? fs
      .readFileSync(envFile, 'utf8')
      .split(/\r?\n/)
      .find((l) => l.startsWith('DATABASE_URL='))
  : undefined;
const dbUrl = process.env.DATABASE_URL || (fromFile ? fromFile.slice('DATABASE_URL='.length).trim() : '');

const email = (process.env.STAFF_EMAIL || '').trim().toLowerCase();
const password = process.env.STAFF_PASSWORD || '';

function fail(msg) {
  console.error(`insert_admin: ${msg}`);
  process.exit(1);
}

if (!dbUrl) fail(`DATABASE_URL not set and not found in ${envFile}`);
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail('STAFF_EMAIL must be a valid email address');
if (password.length < 12) fail('STAFF_PASSWORD must be at least 12 characters');

const isLocal = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(dbUrl);
if (!isLocal && process.env.ALLOW_REMOTE_DB !== 'yes') {
  fail('refusing to write to a non-local database. Set ALLOW_REMOTE_DB=yes only if you really mean to.');
}

const pool = new Pool({ connectionString: dbUrl, ssl: isLocal ? undefined : { rejectUnauthorized: false } });

async function main() {
  const argon2 = await import('argon2');
  const passwordHash = await argon2.hash(password);
  try {
    const role = await pool.query("SELECT id FROM roles WHERE key = 'super_admin'");
    if (!role.rows[0]) fail('roles table has no super_admin row: run npm run db:seed first');
    const res1 = await pool.query(
      `INSERT INTO staff_users (email, full_name, password_hash, role_id, status, password_changed_at)
       VALUES ($1, 'Admin User', $2, $3, 'active', now())
       ON CONFLICT (email) WHERE deleted_at IS NULL DO NOTHING RETURNING id`,
      [email, passwordHash, role.rows[0].id],
    );
    if (res1.rows[0]) console.log('super_admin created for', email);
    else console.log('Staff account already existed for', email, '- left unchanged.');
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
main();
