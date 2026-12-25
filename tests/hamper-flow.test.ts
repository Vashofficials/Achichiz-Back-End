import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type * as DbModule from '../src/config/db.js';
import type * as CartModule from '../src/modules/cart/cart.service.js';
import type * as CatalogueModule from '../src/modules/catalogue/catalogue.service.js';
import type * as CheckoutModule from '../src/modules/checkout/checkout.service.js';
import type * as OrdersModule from '../src/modules/orders/orders.service.js';
import type * as BuilderModule from '../src/modules/admin-builder/admin-builder.service.js';
import type * as AdminOrdersRepo from '../src/modules/admin-orders/admin-orders.repository.js';
import type * as SetupModule from '../src/db/hamper-setup.js';
import type { AppError } from '../src/lib/errors.js';

/**
 * Build Your Own Hamper from the admin's boxes to the order and back to stock.
 *
 * Every box and item is the live one: the page sent a box id where a product
 * variant id belongs, so no hamper could ever be added ("Variant '186aaa62-…'
 * was not found"). Runs on a disposable database built from every migration and
 * needs `MIGRATIONS_PG_ADMIN_URL`; without it the suite is skipped, not passed.
 */
const adminUrl = process.env.MIGRATIONS_PG_ADMIN_URL;
const MIGRATIONS = resolve(import.meta.dirname, '../src/db/migrations');
const dbName = `achichiz_test_hamper_${randomUUID().slice(0, 8)}`;

const BOXES: [handle: string, name: string, pricePaise: number, slots: number, maxGrams: number][] = [
  ['petite-ivory-rigid-box', 'Petite Ivory Rigid Gift Box (3 slots)', 89_900, 3, 1_500],
  ['festive-brocade-sweet-keepsake-box', 'Festive Brocade Sweet Keepsake Box (4 slots)', 79_900, 4, 1_800],
  ['modern-minimalist-acrylic-case', 'Modern Minimalist Acrylic Case (4 slots)', 99_900, 4, 2_000],
  ['executive-walnut-wood-organizer', 'Executive Walnut Wood Desk Organizer Box (5 slots)', 129_900, 5, 2_500],
  ['handwoven-seagrass-picnic-basket', 'Handwoven Seagrass Picnic Basket (6 slots)', 119_900, 6, 3_000],
  ['signature-noir-leather-trunk', 'Signature Noir Leather Trunk (6 slots)', 149_900, 6, 3_000],
  ['royal-wedding-velvet-trousseau', 'Royal Wedding Velvet Trousseau (8 slots)', 289_900, 8, 4_000],
  ['grand-heritage-brass-chest', 'Grand Heritage Brass Chest (9 slots)', 249_900, 9, 4_500],
];
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-/i;

describe.skipIf(!adminUrl)('build your own hamper', () => {
  let admin: pg.Client;
  let client: pg.Client;
  let dbm: typeof DbModule;
  let cart: typeof CartModule;
  let catalogue: typeof CatalogueModule;
  let checkout: typeof CheckoutModule;
  let orders: typeof OrdersModule;
  let builder: typeof BuilderModule;
  let adminOrders: typeof AdminOrdersRepo;
  let setup: typeof SetupModule;

  const rows = async <T extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> =>
    (await client.query<T>(sql, params)).rows;
  const one = async <T extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<T> => {
    const [row] = await rows<T>(sql, params);
    if (!row) throw new Error(`no row: ${sql}`);
    return row;
  };
  const failure = async (work: Promise<unknown>): Promise<AppError> => {
    try {
      await work;
    } catch (err) {
      return err as AppError;
    }
    throw new Error('expected a refusal');
  };

  const boxOf = (handle: string) => catalogue.getHamperTemplate(handle);
  /** Option ids in one box, by the start of the item's name. */
  const pick = async (handle: string, names: (string | [string, number])[]) => {
    const box = await boxOf(handle);
    const all = box.steps.flatMap((s) => s.options);
    return {
      templateId: box.id,
      selections: names.map((n) => {
        const [name, quantity] = typeof n === 'string' ? [n, 1] : n;
        const option = all.find((o) => o.label.includes(name));
        if (!option) throw new Error(`no option ${name} in ${handle}`);
        return { optionId: option.id, quantity };
      }),
    };
  };
  const setStock = async (name: string, qty: number) => {
    await client.query(
      `UPDATE inventory_levels SET on_hand_qty = $2 + reserved_qty
        WHERE hamper_item_id = (SELECT id FROM hamper_items WHERE deleted_at IS NULL AND name LIKE '%' || $1 || '%')`,
      [name, qty],
    );
    await catalogue.invalidateCatalogueCache();
  };
  const stockOf = async (name: string) =>
    one<{ on_hand: number; reserved: number }>(
      `SELECT on_hand_qty::int AS on_hand, reserved_qty::int AS reserved FROM inventory_levels
        WHERE hamper_item_id = (SELECT id FROM hamper_items WHERE deleted_at IS NULL AND name LIKE '%' || $1 || '%')`,
      [name],
    );
  const newCustomer = async () =>
    (await one<{ id: string }>(
      `INSERT INTO customers (full_name, email, mobile) VALUES ('QA Shopper', $1, $2) RETURNING id`,
      [`${randomUUID()}@example.test`, `9${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`],
    )).id;
  const order = (customerId: string, cartToken: string) =>
    checkout.createOrder(customerId, {
      cartToken,
      address: {
        contactName: 'QA Shopper', mobile: '9876543210', line1: '1 Test Road', city: 'Lucknow',
        stateCode: '09', pincode: '226010', countryCode: 'IN', saveToAddressBook: false,
      },
      deliveryType: 'standard',
      paymentMethod: 'cod',
      buyerName: 'QA Shopper',
      buyerEmail: 'qa@example.test',
      buyerMobile: '9876543210',
      isGift: false,
    } as Parameters<typeof checkout.createOrder>[1]);

  const SCENARIO_A = ['Dark Cocoa Truffles', 'Honeyed Walnuts', 'Arabica', 'Bamboo Coasters'];
  const SCENARIO_B = ['Cranberry Crisps', 'Cinnamon Cookies', 'Darjeeling'];

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(adminUrl!);
    url.pathname = `/${dbName}`;
    client = new pg.Client({ connectionString: url.toString() });
    await client.connect();
    // The boxes exist before the migration, as they do live, so it has names to read sizes from.
    for (const f of readdirSync(MIGRATIONS).filter((x) => x.endsWith('.sql')).sort()) {
      if (f.startsWith('0010')) {
        for (const [handle, name, price, , grams] of BOXES) {
          await client.query(
            `INSERT INTO builder_templates (handle, name, base_price_paise, max_weight_grams, status) VALUES ($1,$2,$3,$4,'live')`,
            [handle, name, price, grams],
          );
        }
      }
      await client.query(readFileSync(resolve(MIGRATIONS, f), 'utf8'));
    }
    await client.query(`INSERT INTO gst_states (code, name, is_union_terr) VALUES ('09','Uttar Pradesh',false) ON CONFLICT DO NOTHING`);
    await client.query(`INSERT INTO warehouses (code, name, line1, city, state_code, pincode, is_default) VALUES ('T1','Test','L1','Lucknow','09','226010',true)`);
    await client.query(`WITH z AS (INSERT INTO delivery_zones (code,name,city,state_code,tier,supports_same_day,supports_cod) VALUES ('LKO','Lucknow','Lucknow','09','tier_1',true,true) RETURNING id)
                        INSERT INTO delivery_zone_pincodes (pincode, zone_id, city, state_code) SELECT '226010', id, 'Lucknow', '09' FROM z`);

    process.env.DATABASE_URL = url.toString();
    dbm = await import('../src/config/db.js');
    cart = await import('../src/modules/cart/cart.service.js');
    catalogue = await import('../src/modules/catalogue/catalogue.service.js');
    checkout = await import('../src/modules/checkout/checkout.service.js');
    orders = await import('../src/modules/orders/orders.service.js');
    builder = await import('../src/modules/admin-builder/admin-builder.service.js');
    adminOrders = await import('../src/modules/admin-orders/admin-orders.repository.js');
    setup = await import('../src/db/hamper-setup.js');
    await catalogue.invalidateCatalogueCache();
  }, 120_000);

  afterAll(async () => {
    await catalogue?.invalidateCatalogueCache();
    await dbm?.pool.end().catch(() => undefined);
    await client?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin?.end();
  });

  const inTx = async (work: typeof SetupModule.applySetup, keep: boolean) => {
    const c = await dbm.pool.connect();
    try {
      await c.query('BEGIN');
      const report = await work(c);
      await c.query(keep ? 'COMMIT' : 'ROLLBACK');
      return report;
    } finally {
      c.release();
      await catalogue.invalidateCatalogueCache();
    }
  };

  it('reads each box size from its name and offers no box that has no items yet', async () => {
    const sizes = await rows<{ handle: string; slot_capacity: number }>('SELECT handle, slot_capacity FROM builder_templates');
    expect(Object.fromEntries(sizes.map((s) => [s.handle, s.slot_capacity]))).toEqual(
      Object.fromEntries(BOXES.map(([handle, , , slots]) => [handle, slots])),
    );
    expect((await catalogue.listHamperTemplates({ page: 1, perPage: 50 } as never)).items).toEqual([]);
  });

  it('sets the items up once, and can undo it', async () => {
    expect((await inTx(setup.applySetup, true)).changes).toBe(14 + 8);
    expect((await inTx(setup.applySetup, true)).changes).toBe(0);
    expect((await inTx(setup.rollbackSetup, true)).changes).toBe(24 + 14);
    expect((await one<{ n: number }>('SELECT count(*)::int n FROM builder_template_steps')).n).toBe(0);
    expect((await inTx(setup.applySetup, true)).changes).toBe(14 + 8);
    expect((await catalogue.listHamperTemplates({ page: 1, perPage: 50 } as never)).items).toHaveLength(8);
  });

  it('sells nothing until staff count the stock', async () => {
    const refused = await failure(
      cart.addHamper(undefined, { ...(await pick('petite-ivory-rigid-box', SCENARIO_B)), quantity: 1 }),
    );
    expect(refused.code).toBe('hamper_item_out_of_stock');
    expect(refused.message).toMatch(/is out of stock/);
    await client.query(`UPDATE inventory_levels SET on_hand_qty = 100 WHERE hamper_item_id IS NOT NULL`);
    await catalogue.invalidateCatalogueCache();
  });

  it('answers the old request, a box id sent as a variant id, without showing the id', async () => {
    for (const handle of ['executive-walnut-wood-organizer', 'petite-ivory-rigid-box']) {
      const box = await boxOf(handle);
      const refused = await failure(cart.addLine(undefined, { variantId: box.id, quantity: 1, addOns: [] }));
      expect(refused.status).toBe(404);
      expect(refused.message).toBe('This product is no longer available.');
    }
  });

  it('adds both reported hampers at the reported totals', async () => {
    const a = await cart.addHamper(undefined, { ...(await pick('executive-walnut-wood-organizer', SCENARIO_A)), quantity: 1 });
    expect(a.lines).toHaveLength(1);
    expect(a.lines[0]).toMatchObject({
      title: 'Custom Hamper: Executive Walnut Wood Desk Organizer Box',
      unitPricePaise: 303_900,
      lineTotalPaise: 303_900,
      variantId: null,
      inStock: true,
      hamper: { itemCount: 4, slotCapacity: 5, slotsUsed: 4, productWeightGrams: 440, boxPricePaise: 129_900, issues: [] },
    });
    expect(a.lines[0]!.hamper!.components.map((c) => c.unitPricePaise)).toEqual([42_000, 48_000, 48_000, 36_000]);

    const b = await cart.addHamper(undefined, { ...(await pick('petite-ivory-rigid-box', SCENARIO_B)), quantity: 1 });
    expect(b.lines[0]).toMatchObject({ unitPricePaise: 215_900, hamper: { itemCount: 3, productWeightGrams: 330 } });
  });

  it('adds every box at its smallest and largest valid size, and refuses one more', async () => {
    for (const [handle, , boxPrice, slots] of BOXES) {
      const box = await boxOf(handle);
      const [treats, drinks, decor] = box.steps.map((s) => s.options);
      const min = await cart.addHamper(undefined, {
        templateId: box.id, quantity: 1, selections: treats!.slice(0, 2).map((o) => ({ optionId: o.id, quantity: 1 })),
      });
      expect(min.lines[0]!.unitPricePaise, handle).toBe(boxPrice + treats![0]!.pricePaise + treats![1]!.pricePaise);

      const order_ = [...treats!.slice(0, Math.max(4, slots - 4)), ...drinks!.slice(0, 2), ...decor!.slice(0, 2)];
      const full = order_.slice(0, slots);
      expect(full, `${handle} can be filled`).toHaveLength(slots);
      const max = await cart.addHamper(undefined, {
        templateId: box.id, quantity: 1, selections: full.map((o) => ({ optionId: o.id, quantity: 1 })),
      });
      expect(max.lines[0]!.unitPricePaise, handle).toBe(boxPrice + full.reduce((n, o) => n + o.pricePaise, 0));

      if (order_.length > slots) {
        const over = await failure(
          cart.addHamper(undefined, {
            templateId: box.id, quantity: 1, selections: order_.slice(0, slots + 1).map((o) => ({ optionId: o.id, quantity: 1 })),
          }),
        );
        expect(over.code, handle).toBe('hamper_over_capacity');
        expect(over.message).not.toMatch(UUID);
      }
    }
  });

  it('sells every item in every box at its own price and weight', async () => {
    for (const [handle, , boxPrice] of BOXES) {
      const box = await boxOf(handle);
      const treats = box.steps[0]!.options;
      expect(box.steps.flatMap((s) => s.options)).toHaveLength(14);
      for (const option of box.steps.flatMap((s) => s.options)) {
        const chosen = [...treats.filter((t) => t.id !== option.id).slice(0, 2), option];
        const added = await cart.addHamper(undefined, {
          templateId: box.id, quantity: 1, selections: chosen.map((o) => ({ optionId: o.id, quantity: 1 })),
        });
        expect(added.lines[0], `${handle} ${option.label}`).toMatchObject({
          unitPricePaise: boxPrice + chosen.reduce((n, o) => n + o.pricePaise, 0),
          hamper: { itemCount: 3, productWeightGrams: chosen.reduce((n, o) => n + (o.weightGrams ?? 0), 0) },
        });
      }
    }
  }, 60_000);

  it('reports every problem at once, each against its own item or step', async () => {
    await setStock('Honeyed Walnuts', 0);
    const refused = await failure(
      cart.addHamper(undefined, { ...(await pick('executive-walnut-wood-organizer', ['Honeyed Walnuts'])), quantity: 1 }),
    );
    expect(refused.issues?.map((i) => [i.path.split('.')[0], i.code])).toEqual([
      ['selections', 'hamper_item_out_of_stock'],
      ['steps', 'hamper_step_min'],
    ]);
    await setStock('Honeyed Walnuts', 100);
  });

  it('keeps identical hampers on one line and different ones apart', async () => {
    const a = await pick('executive-walnut-wood-organizer', SCENARIO_A);
    const first = await cart.addHamper(undefined, { ...a, quantity: 1 });
    const again = await cart.addHamper(first.token!, { ...a, selections: [...a.selections].reverse(), quantity: 1 });
    expect(again.lines.map((l) => l.quantity)).toEqual([2]);
    const card = await cart.addHamper(first.token!, { ...a, quantity: 1, personalisation: { Message: 'With love', Name: ' ' } });
    expect(card.lines.map((l) => l.quantity)).toEqual([2, 1]);
    expect(card.lines[1]!.personalisation).toEqual({ Message: 'With love' });
    const other = await cart.addHamper(first.token!, { ...(await pick('petite-ivory-rigid-box', SCENARIO_B)), quantity: 1 });
    expect(other.lines).toHaveLength(3);
    expect((await cart.removeLine(first.token!, other.lines[2]!.id)).lines).toHaveLength(2);
  });

  it('changes a hamper in place, and changes nothing when the change is refused', async () => {
    const first = await cart.addHamper(undefined, { ...(await pick('executive-walnut-wood-organizer', SCENARIO_A)), quantity: 2 });
    const line = first.lines[0]!;
    const refused = await failure(cart.replaceHamper(first.token!, line.id, await pick('petite-ivory-rigid-box', SCENARIO_A)));
    expect(refused.code).toBe('hamper_over_capacity');
    expect((await cart.getCart(first.token!)).lines[0]).toMatchObject({ id: line.id, unitPricePaise: 303_900, quantity: 2 });

    const changed = await cart.replaceHamper(first.token!, line.id, await pick('petite-ivory-rigid-box', SCENARIO_B));
    expect(changed.lines).toHaveLength(1);
    expect(changed.lines[0]).toMatchObject({ id: line.id, unitPricePaise: 215_900, quantity: 2 });

    const second = await cart.addHamper(first.token!, { ...(await pick('executive-walnut-wood-organizer', SCENARIO_A)), quantity: 1 });
    const twin = await cart.replaceHamper(first.token!, second.lines[1]!.id, await pick('petite-ivory-rigid-box', SCENARIO_B));
    expect(twin.lines.map((l) => l.quantity)).toEqual([3]);
  });

  it('follows the shopper through sign-in', async () => {
    const customerId = await newCustomer();
    const own = await cart.addHamper(undefined, { ...(await pick('petite-ivory-rigid-box', SCENARIO_B)), quantity: 1 }, customerId);
    const guest = await cart.addHamper(undefined, { ...(await pick('petite-ivory-rigid-box', SCENARIO_B)), quantity: 1 });
    await cart.addHamper(guest.token!, { ...(await pick('executive-walnut-wood-organizer', SCENARIO_A)), quantity: 1 });
    const merged = await cart.mergeCart(customerId, guest.token!);
    expect(merged.lines.map((l) => [l.unitPricePaise, l.quantity]).sort()).toEqual([[215_900, 2], [303_900, 1]]);
    expect(own.token).toBeTruthy();
  });

  it('orders a hamper, reserves every item once, and gives the stock back on cancel', async () => {
    const customerId = await newCustomer();
    const c = await cart.addHamper(
      undefined,
      { ...(await pick('executive-walnut-wood-organizer', SCENARIO_A)), quantity: 2, personalisation: { Name: 'Asha', Message: 'Happy new year' } },
      customerId,
    );
    const before = await stockOf('Dark Cocoa Truffles');
    const placed = await order(customerId, c.token!);
    expect(placed.totalPaise).toBe(607_800);

    for (const name of SCENARIO_A) expect((await stockOf(name)).reserved, name).toBe(before.reserved + 2);
    const mine = await orders.getMyOrder(customerId, placed.orderId);
    expect(mine.lines[0]).toMatchObject({
      variantId: null,
      quantity: 2,
      unitPricePaise: 303_900,
      hamper: { boxName: 'Executive Walnut Wood Desk Organizer Box', itemCount: 4, slotCapacity: 5, productWeightGrams: 440 },
    });
    expect(mine.lines[0]!.hamper!.components.map((x) => x.sku)).toEqual([
      'HMP-BYO-COCOA-TRUFFLES', 'HMP-BYO-HONEYED-NUTS', 'HMP-BYO-ARABICA-DRIP', 'HMP-BYO-BAMBOO-COASTERS',
    ]);

    // A later price change does not reach the order.
    await client.query(`UPDATE hamper_items SET price_paise = 99900 WHERE sku = 'HMP-BYO-COCOA-TRUFFLES'`);
    expect((await orders.getMyOrder(customerId, placed.orderId)).lines[0]!.hamper!.components[0]!.unitPricePaise).toBe(42_000);
    await client.query(`UPDATE hamper_items SET price_paise = 42000 WHERE sku = 'HMP-BYO-COCOA-TRUFFLES'`);

    await orders.cancelMyOrder(customerId, placed.orderId, undefined);
    for (const name of SCENARIO_A) expect((await stockOf(name)).reserved, name).toBe(before.reserved);
  });

  it('takes the items off the shelf once when the hamper is dispatched', async () => {
    const customerId = await newCustomer();
    const c = await cart.addHamper(undefined, { ...(await pick('petite-ivory-rigid-box', SCENARIO_B)), quantity: 1 }, customerId);
    const before = await stockOf('Darjeeling');
    const placed = await order(customerId, c.token!);
    const ref = { id: placed.orderId, orderNo: placed.orderNo };
    await dbm.db.transaction((tx) => adminOrders.consumeReservations(tx, ref, null));
    await dbm.db.transaction((tx) => adminOrders.consumeReservations(tx, ref, null));
    expect(await stockOf('Darjeeling')).toEqual({ on_hand: before.on_hand - 1, reserved: before.reserved });
    const moves = await rows(`SELECT 1 FROM stock_movements WHERE reference_id = $1`, [placed.orderId]);
    expect(moves).toHaveLength(3);
  });

  it('sells the last unit to one of two shoppers, and leaves nothing half-done for the other', async () => {
    await setStock('Darjeeling', 1);
    const shoppers = await Promise.all([newCustomer(), newCustomer()]);
    const carts: Awaited<ReturnType<typeof cart.addHamper>>[] = [];
    for (const id of shoppers) {
      carts.push(await cart.addHamper(undefined, { ...(await pick('petite-ivory-rigid-box', SCENARIO_B)), quantity: 1 }, id));
    }
    const cranberry = await stockOf('Cranberry Crisps');
    const results = await Promise.allSettled(shoppers.map((id, i) => order(id, carts[i]!.token!)));
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const refused = (results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason as AppError;
    expect(refused.message).not.toMatch(UUID);
    expect((await stockOf('Darjeeling')).reserved).toBeGreaterThan(0);
    expect((await stockOf('Cranberry Crisps')).reserved).toBe(cranberry.reserved + 1);
    const loser = shoppers[results.findIndex((r) => r.status === 'rejected')]!;
    expect((await one<{ n: number }>('SELECT count(*)::int n FROM orders WHERE customer_id = $1', [loser])).n).toBe(0);
    await setStock('Darjeeling', 100);
  });

  it('adds up an item shared by two hampers before taking the order', async () => {
    await setStock('Darjeeling', 1);
    const customerId = await newCustomer();
    const c = await cart.addHamper(undefined, { ...(await pick('petite-ivory-rigid-box', SCENARIO_B)), quantity: 1 }, customerId);
    await cart.addHamper(c.token!, { ...(await pick('petite-ivory-rigid-box', ['Cocoa Truffles', 'Cinnamon Cookies', 'Darjeeling'])), quantity: 1 }, customerId);
    const refused = await failure(order(customerId, c.token!));
    expect(refused.code).toBe('insufficient_stock');
    expect(refused.message).toBe('Not enough stock for “Darjeeling First Flush Single-Estate Loose Tea”.');
    await setStock('Darjeeling', 100);
  });

  it('stops at checkout when an item is switched off after it was added, and names it', async () => {
    const customerId = await newCustomer();
    const c = await cart.addHamper(undefined, { ...(await pick('petite-ivory-rigid-box', SCENARIO_B)), quantity: 1 }, customerId);
    await client.query(`UPDATE hamper_items SET status = 'inactive' WHERE sku = 'HMP-BYO-CINNAMON-COOKIES'`);
    const seen = await cart.getCart(c.token!, customerId);
    expect(seen.lines[0]).toMatchObject({ inStock: false, hamper: { issues: [{ code: 'hamper_item_unavailable' }] } });
    const refused = await failure(order(customerId, c.token!));
    expect(refused.message).toBe('“Belgian Spiced Cinnamon Cookies” is no longer available. Please review your hamper.');
    await client.query(`UPDATE hamper_items SET status = 'active' WHERE sku = 'HMP-BYO-CINNAMON-COOKIES'`);
    expect((await order(customerId, c.token!)).totalPaise).toBe(215_900);
  });

  it('still lists a sold-out item, but not one staff switched off', async () => {
    const listed = async () => {
      await catalogue.invalidateCatalogueCache();
      const box = await catalogue.getHamperTemplate('petite-ivory-rigid-box');
      return box.steps.flatMap((s) => s.options).find((o) => o.label.includes('Cinnamon Cookies'));
    };
    const level = `hamper_item_id = (SELECT id FROM hamper_items WHERE sku = 'HMP-BYO-CINNAMON-COOKIES' AND deleted_at IS NULL)`;
    const { on_hand_qty: counted } = await one<{ on_hand_qty: number }>(`SELECT on_hand_qty FROM inventory_levels WHERE ${level}`);

    await client.query(`UPDATE inventory_levels SET on_hand_qty = reserved_qty WHERE ${level}`);
    expect(await listed()).toMatchObject({ stock: 'out', availableQty: 0 });
    await client.query(`UPDATE inventory_levels SET on_hand_qty = $1 WHERE ${level}`, [counted]);

    await client.query(`UPDATE hamper_items SET status = 'inactive' WHERE sku = 'HMP-BYO-CINNAMON-COOKIES'`);
    expect(await listed()).toBeUndefined();
    await client.query(`UPDATE hamper_items SET status = 'active' WHERE sku = 'HMP-BYO-CINNAMON-COOKIES'`);
    expect(await listed()).toMatchObject({ stock: 'in' });
  });

  it('lets staff change a box without breaking hampers already in carts', async () => {
    const chosen = await pick('petite-ivory-rigid-box', SCENARIO_B);
    const c = await cart.addHamper(undefined, { ...chosen, quantity: 1 });
    const before = await builder.getBuilderTemplate(chosen.templateId);
    expect(before.setupProblems).toEqual([]);

    // Reverse the steps, rename one, and give the box four slots.
    const steps = [...before.steps].reverse().map((s, i) => ({ ...s, position: i + 1, title: s.title.replace('Treats', 'Sweets') }));
    const after = await builder.updateBuilderTemplate(before.id, { slotCapacity: 4, basePricePaise: 95_000, steps });
    expect(after.steps.map((s) => s.id)).toEqual(steps.map((s) => s.id));
    expect(after.steps.flatMap((s) => s.options.map((o) => o.id)).sort()).toEqual(
      before.steps.flatMap((s) => s.options.map((o) => o.id)).sort(),
    );
    const line = (await cart.getCart(c.token!)).lines[0]!;
    expect(line).toMatchObject({ unitPricePaise: 95_000 + 126_000, priceChanged: true, hamper: { slotCapacity: 4, issues: [] } });

    const refused = await failure(builder.updateBuilderTemplate(before.id, { slotCapacity: 1 }));
    expect(refused.message).toMatch(/cannot go live yet.*at least 2 slots but the box has 1/);
    expect((await builder.getBuilderTemplate(before.id)).slotCapacity).toBe(4);
  });

  it('will not undo the set-up of an item that has stock', async () => {
    const report = await inTx(setup.rollbackSetup, false);
    expect(report.lines.filter((l) => l.startsWith('keep'))).toHaveLength(14);
  });
});
