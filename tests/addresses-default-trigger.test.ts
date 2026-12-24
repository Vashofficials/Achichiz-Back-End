import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * ACH-P2-017 regression: moving the default address must not 500.
 *
 * `trg_ensure_default_address` used to fire per statement and re-promote the
 * old default between "clear the incumbent" and "set the new one", so the
 * second statement violated `uq_one_default_address_per_customer`.
 *
 * Part 1 is static and always runs. Part 2 builds a disposable database from
 * every migration and replays the service's exact write order; it needs a
 * Postgres server where it may CREATE DATABASE, given as
 * `MIGRATIONS_PG_ADMIN_URL` (e.g. postgres://user@127.0.0.1:55432/postgres).
 * Without that variable Part 2 is reported as skipped, never as passed.
 */

const MIGRATIONS = resolve(import.meta.dirname, '../src/db/migrations');

const first = <T>(r: { rows: T[] }): T => {
  const row = r.rows[0];
  if (row === undefined) throw new Error('query returned no row');
  return row;
};

describe('default-address trigger definition', () => {
  it('the latest definition of trg_ensure_default_address is deferred to commit', () => {
    const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();
    const defining = files.filter((f) => /CREATE (CONSTRAINT )?TRIGGER trg_ensure_default_address/.test(readFileSync(resolve(MIGRATIONS, f), 'utf8')));
    const latest = readFileSync(resolve(MIGRATIONS, defining.at(-1)!), 'utf8');
    expect(latest).toMatch(/CREATE CONSTRAINT TRIGGER trg_ensure_default_address[\s\S]*DEFERRABLE INITIALLY DEFERRED/);
  });
});

const adminUrl = process.env.MIGRATIONS_PG_ADMIN_URL;

describe.skipIf(!adminUrl)('default address hand-over on a migrated database', () => {
  const dbName = `achichiz_test_addr_${randomUUID().slice(0, 8)}`;
  let admin: pg.Client;
  let client: pg.Client;
  let customerId: string;

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(adminUrl!);
    url.pathname = `/${dbName}`;
    client = new pg.Client({ connectionString: url.toString() });
    await client.connect();
    for (const f of readdirSync(MIGRATIONS).filter((x) => x.endsWith('.sql')).sort()) {
      await client.query(readFileSync(resolve(MIGRATIONS, f), 'utf8'));
    }
    await client.query(`INSERT INTO gst_states (code, name, is_union_terr) VALUES ('09', 'Uttar Pradesh', false) ON CONFLICT DO NOTHING`);
    customerId = first(await client.query<{ id: string }>(`INSERT INTO customers (email, full_name) VALUES ('addr.test@achichiz.test', 'Address Test') RETURNING id`)).id;
  }, 120_000);

  afterAll(async () => {
    await client?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin?.end();
  });

  const insert = async (label: string, isDefault: boolean) =>
    first(
      await client.query<{ id: string }>(
        `INSERT INTO addresses (customer_id, label, contact_name, mobile, line1, city, state_code, pincode, is_default)
         VALUES ($1, $2, 'Test', '9876500001', 'Line 1', 'Lucknow', '09', '226010', $3) RETURNING id`,
        [customerId, label, isDefault],
      )
    ).id;
  const defaults = async () =>
    (await client.query<{ id: string }>(`SELECT id FROM addresses WHERE customer_id = $1 AND is_default AND deleted_at IS NULL`, [customerId])).rows.map((r) => r.id);

  it('first address becomes the default; a second one does not', async () => {
    const home = await insert('Home', false);
    await insert('Office', false);
    expect(await defaults()).toEqual([home]);
  });

  it('clear-then-set in one transaction moves the flag (was 23505)', async () => {
    const office = first(await client.query<{ id: string }>(`SELECT id FROM addresses WHERE customer_id = $1 AND label = 'Office'`, [customerId])).id;
    await client.query('BEGIN');
    await client.query(`UPDATE addresses SET is_default = false WHERE customer_id = $1 AND is_default AND id <> $2`, [customerId, office]);
    await client.query(`UPDATE addresses SET is_default = true WHERE id = $1`, [office]);
    await client.query('COMMIT');
    expect(await defaults()).toEqual([office]);
  });

  it('a new address saved as default takes the flag in one transaction', async () => {
    await client.query('BEGIN');
    await client.query(`UPDATE addresses SET is_default = false WHERE customer_id = $1 AND is_default`, [customerId]);
    const gift = await insert('Gift', true);
    await client.query('COMMIT');
    expect(await defaults()).toEqual([gift]);
  });

  it('deleting the default still promotes the oldest surviving address at commit', async () => {
    const [current] = await defaults();
    await client.query(`UPDATE addresses SET deleted_at = now(), is_default = false WHERE id = $1`, [current]);
    const oldest = first(await client.query<{ id: string }>(`SELECT id FROM addresses WHERE customer_id = $1 AND deleted_at IS NULL ORDER BY created_at LIMIT 1`, [customerId])).id;
    expect(await defaults()).toEqual([oldest]);
  });

  it('two defaults at once are still refused by the unique index', async () => {
    const extra = await insert('Extra', false);
    await expect(client.query(`UPDATE addresses SET is_default = true WHERE id = $1`, [extra])).rejects.toThrow(/uq_one_default_address_per_customer/);
  });
});
