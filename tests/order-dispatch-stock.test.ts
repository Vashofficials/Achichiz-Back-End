import type * as RepoModule from '../src/modules/admin-orders/admin-orders.repository.js';
import type * as DbModule from '../src/config/db.js';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * ACH-P1-011 regression: dispatching an order must take its reserved units off
 * the shelf, once.
 *
 * Runs `consumeReservations` against a disposable database built from every
 * migration. Needs `MIGRATIONS_PG_ADMIN_URL` (a server where it may CREATE
 * DATABASE); without it the suite is reported as skipped, never as passed.
 */
const adminUrl = process.env.MIGRATIONS_PG_ADMIN_URL;
const MIGRATIONS = resolve(import.meta.dirname, '../src/db/migrations');
const dbName = `achichiz_test_dispatch_${randomUUID().slice(0, 8)}`;

const first = <T>(r: { rows: T[] }): T => {
  const row = r.rows[0];
  if (row === undefined) throw new Error('query returned no row');
  return row;
};

describe.skipIf(!adminUrl)('consumeReservations on dispatch', () => {
  let admin: pg.Client;
  let client: pg.Client;
  let repo: typeof RepoModule;
  let dbm: typeof DbModule;
  const ids = { order: '', levelA: '', levelB: '' };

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
    const wh = first(await client.query<{ id: string }>(`INSERT INTO warehouses (code, name, line1, city, state_code, pincode) VALUES ('T1','Test','L1','Lucknow','09','226010') RETURNING id`)).id;
    const prod = first(await client.query<{ id: string }>(`INSERT INTO products (handle, title) VALUES ('t-prod','T') RETURNING id`)).id;
    const vA = first(await client.query<{ id: string }>(`INSERT INTO product_variants (product_id, sku, option_value, price_paise) VALUES ($1,'T-A','aa',1000) RETURNING id`, [prod])).id;
    const vB = first(await client.query<{ id: string }>(`INSERT INTO product_variants (product_id, sku, option_value, price_paise) VALUES ($1,'T-B','bb',2000) RETURNING id`, [prod])).id;
    ids.levelA = first(await client.query<{ id: string }>(`INSERT INTO inventory_levels (variant_id, warehouse_id, on_hand_qty, reserved_qty) VALUES ($1,$2,10,2) RETURNING id`, [vA, wh])).id;
    ids.levelB = first(await client.query<{ id: string }>(`INSERT INTO inventory_levels (variant_id, warehouse_id, on_hand_qty, reserved_qty) VALUES ($1,$2,3,1) RETURNING id`, [vB, wh])).id;
    await client.query('BEGIN');
    ids.order = first(await client.query<{ id: string }>(
      `INSERT INTO orders (order_no, buyer_name, ship_line1, ship_city, ship_state_code, ship_pincode, place_of_supply_state_code, is_interstate, subtotal_paise, taxable_paise, total_paise)
       VALUES ('ACH900001','T','L1','Lucknow','09','226010','09',false,4000,4000,4000) RETURNING id`)).id;
    await client.query(`INSERT INTO order_lines (order_id, variant_id, sku_snapshot, title_snapshot, quantity, unit_price_paise, gross_paise, taxable_paise) VALUES ($1,$2,'T-A','T',2,1000,2000,2000),($1,$3,'T-B','T',1,2000,2000,2000)`, [ids.order, vA, vB]);
    await client.query('COMMIT');
    await client.query(`INSERT INTO inventory_reservations (inventory_level_id, quantity, order_id, reason) VALUES ($1,2,$3,'order'),($2,1,$3,'order')`, [ids.levelA, ids.levelB, ids.order]);

    process.env.DATABASE_URL = url.toString();
    dbm = await import('../src/config/db.js');
    repo = await import('../src/modules/admin-orders/admin-orders.repository.js');
  }, 120_000);

  afterAll(async () => {
    await (dbm as unknown as { pool?: { end: () => Promise<void> } })?.pool?.end?.().catch(() => undefined);
    await client?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin?.end();
  });

  const level = async (id: string) =>
    first(await client.query<{ on_hand: number; reserved: number }>(`SELECT on_hand_qty::int AS on_hand, reserved_qty::int AS reserved FROM inventory_levels WHERE id = $1`, [id]));

  it('takes each reserved unit off on-hand and closes the reservation, with an outbound movement per level', async () => {
    await dbm.db.transaction((tx) => repo.consumeReservations(tx, { id: ids.order, orderNo: 'ACH900001' }, null));
    expect(await level(ids.levelA)).toEqual({ on_hand: 8, reserved: 0 });
    expect(await level(ids.levelB)).toEqual({ on_hand: 2, reserved: 0 });
    const open = first(await client.query<{ n: number }>(`SELECT count(*)::int n FROM inventory_reservations WHERE order_id = $1 AND released_at IS NULL`, [ids.order])).n;
    expect(open).toBe(0);
    const moves = (await client.query(`SELECT inventory_level_id, movement_type, quantity_delta, balance_after, reference_type, reference_label FROM stock_movements WHERE reference_id = $1 ORDER BY quantity_delta`, [ids.order])).rows;
    expect(moves).toEqual([
      { inventory_level_id: ids.levelA, movement_type: 'outbound', quantity_delta: -2, balance_after: 8, reference_type: 'order', reference_label: 'ACH900001' },
      { inventory_level_id: ids.levelB, movement_type: 'outbound', quantity_delta: -1, balance_after: 2, reference_type: 'order', reference_label: 'ACH900001' },
    ]);
  });

  it('is idempotent: a second dispatch moves nothing', async () => {
    await dbm.db.transaction((tx) => repo.consumeReservations(tx, { id: ids.order, orderNo: 'ACH900001' }, null));
    expect(await level(ids.levelA)).toEqual({ on_hand: 8, reserved: 0 });
    const n = first(await client.query<{ n: number }>(`SELECT count(*)::int n FROM stock_movements WHERE reference_id = $1`, [ids.order])).n;
    expect(n).toBe(2);
  });
});
