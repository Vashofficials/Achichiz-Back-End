/**
 * Moves the Build Your Own Hamper choices out of the website's code and into the
 * catalogue, where staff can manage them.
 *
 * Until now the builder page offered 14 items that existed only as constants in
 * its source. They had no record, no stock and no picture, so nothing the page
 * sent could ever be matched to something to sell. This creates those 14 as
 * hamper items and gives each box that has no steps the same three steps the
 * page showed.
 *
 *   npx tsx src/db/hamper-setup.ts                      show what would change
 *   npx tsx src/db/hamper-setup.ts --apply              do it
 *   npx tsx src/db/hamper-setup.ts --rollback           show what undoing would remove
 *   npx tsx src/db/hamper-setup.ts --rollback --apply   undo it
 *
 * In the production image: `node dist/db/hamper-setup.js …`.
 *
 * It never overwrites: an item whose SKU exists and a box that already has steps
 * are left alone, so running it twice changes nothing. Items are created with NO
 * stock and NO photo. Every one shows as out of stock until staff count it, which
 * is deliberate: whether these goods are really on the shelf is not something
 * this script can know.
 */

import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { closeDb, pool } from '../config/db.js';
import { invalidateCatalogueCache } from '../modules/catalogue/catalogue.service.js';

const SKU_PREFIX = 'HMP-BYO-';

type StepKey = 'treats' | 'beverages' | 'decor';

const STEPS: { key: StepKey; title: string; note: string; min: number; max: number }[] = [
  { key: 'treats', title: 'Treats & Confections', note: 'Sweet and savoury treats for the box.', min: 2, max: 4 },
  { key: 'beverages', title: 'Artisan Beverages', note: 'Teas, coffee and drinks.', min: 0, max: 2 },
  { key: 'decor', title: 'Keepsakes & Décor', note: 'Something that stays after the treats are gone.', min: 0, max: 2 },
];

/**
 * Treats fill whatever the other steps leave, so that the largest box can be filled too:
 * four treats, two drinks and two keepsakes only make eight, and one box has nine slots.
 */
const maxOf = (step: (typeof STEPS)[number], slots: number): number =>
  step.key === 'treats'
    ? Math.max(step.max, slots - STEPS.reduce((n, s) => n + (s.key === 'treats' ? 0 : s.max), 0))
    : step.max;

/** Names, prices and weights exactly as the website published them. */
const ITEMS: { code: string; step: StepKey; name: string; price: number; grams: number; pack: string | null }[] = [
  { code: 'SAFFRON-BRITTLE', step: 'treats', name: 'Kashmiri Saffron & Pistachio Brittle', price: 45_000, grams: 150, pack: '150 g' },
  { code: 'ALMOND-CRUNCH', step: 'treats', name: 'Artisanal Roasted Almond Crunch', price: 38_000, grams: 120, pack: '120 g' },
  { code: 'COCOA-TRUFFLES', step: 'treats', name: 'Single-Origin Dark Cocoa Truffles', price: 42_000, grams: 100, pack: '100 g' },
  { code: 'HONEYED-NUTS', step: 'treats', name: 'Organic Honeyed Walnuts & Cashews', price: 48_000, grams: 140, pack: '140 g' },
  { code: 'CRANBERRY-CRISPS', step: 'treats', name: 'Handcrafted Dried Cranberry Crisps', price: 32_000, grams: 100, pack: '100 g' },
  { code: 'CINNAMON-COOKIES', step: 'treats', name: 'Belgian Spiced Cinnamon Cookies', price: 39_000, grams: 130, pack: '130 g' },
  { code: 'DARJEELING-TEA', step: 'beverages', name: 'Darjeeling First Flush Single-Estate Loose Tea', price: 55_000, grams: 100, pack: '100 g' },
  { code: 'HIBISCUS-ELIXIR', step: 'beverages', name: 'Cold-Pressed Hibiscus & Berry Elixir (Non-Alcoholic)', price: 35_000, grams: 250, pack: null },
  { code: 'ARABICA-DRIP', step: 'beverages', name: 'Estate Blend Arabica Pour-Over Drip Bags', price: 48_000, grams: 120, pack: 'Set of 5' },
  { code: 'KASHMIRI-KAHWA', step: 'beverages', name: 'Ceremonial Kashmiri Kahwa with Saffron & Almonds', price: 42_000, grams: 100, pack: '100 g' },
  { code: 'URLI-CANDLE', step: 'decor', name: 'Hand-Poured Soy Wax Candle in Brass Urli', price: 59_000, grams: 180, pack: null },
  { code: 'BELL-TEALIGHT', step: 'decor', name: 'Pure Brass Bell & Terracotta Tealight Set', price: 44_000, grams: 150, pack: null },
  { code: 'BAMBOO-COASTERS', step: 'decor', name: 'Natural Handwoven Bamboo Coasters', price: 36_000, grams: 80, pack: 'Set of 4' },
  { code: 'LAVENDER-MIST', step: 'decor', name: 'Organic Lavender Wardrobe Sachet & Rose Mist', price: 39_000, grams: 90, pack: null },
];

const CATEGORY: Record<StepKey, string> = { treats: 'Gourmet', beverages: 'Beverage', decor: 'Décor' };

const print = (text: string): void => void process.stdout.write(`${text}\n`);

type Report = { lines: string[]; changes: number };

export async function applySetup(client: pg.PoolClient): Promise<Report> {
  const lines: string[] = [];
  let changes = 0;
  const itemIds = new Map<string, string>();

  for (const item of ITEMS) {
    const sku = `${SKU_PREFIX}${item.code}`;
    const found = await client.query<{ id: string }>(
      'SELECT id FROM hamper_items WHERE sku = $1 AND deleted_at IS NULL',
      [sku],
    );
    let id = found.rows[0]?.id;
    if (id) {
      lines.push(`keep    item ${sku}`);
    } else {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO hamper_items (sku, name, category, price_paise, pack_size, unit, weight_grams, is_perishable)
         VALUES ($1, $2, $3, $4, $5, 'pcs', $6, $7) RETURNING id`,
        [sku, item.name, CATEGORY[item.step], item.price, item.pack, item.grams, item.step !== 'decor'],
      );
      id = inserted.rows[0]!.id;
      // A zero level in the default warehouse, so staff have a row to put the count in.
      await client.query(
        `INSERT INTO inventory_levels (hamper_item_id, warehouse_id)
         SELECT $1, id FROM warehouses WHERE status = 'active' AND deleted_at IS NULL
          ORDER BY is_default DESC, code LIMIT 1`,
        [id],
      );
      lines.push(`create  item ${sku}  ₹${item.price / 100}  ${item.grams} g  “${item.name}”`);
      changes += 1;
    }
    itemIds.set(item.code, id);
  }

  const boxes = await client.query<{ id: string; name: string; slot_capacity: number | null; steps: number; position: number }>(
    `SELECT t.id, t.name, t.slot_capacity, t.position,
            (SELECT count(*)::int FROM builder_template_steps s WHERE s.template_id = t.id) AS steps
       FROM builder_templates t WHERE t.deleted_at IS NULL
      ORDER BY t.slot_capacity NULLS LAST, t.base_price_paise, t.name FOR UPDATE`,
  );
  const unordered = boxes.rows.every((b) => b.position === 0);

  for (const [index, box] of boxes.rows.entries()) {
    if (box.steps > 0) {
      lines.push(`keep    box “${box.name}” (it already has ${box.steps} steps)`);
      continue;
    }
    if (box.slot_capacity === null) {
      lines.push(`skip    box “${box.name}”: set its number of slots in the admin first`);
      continue;
    }
    if (unordered) await client.query('UPDATE builder_templates SET position = $2 WHERE id = $1', [box.id, index + 1]);
    for (const [stepIndex, step] of STEPS.entries()) {
      const row = await client.query<{ id: string }>(
        `INSERT INTO builder_template_steps (template_id, position, title, note, min_choices, max_choices, step_kind)
         VALUES ($1, $2, $3, $4, $5, $6, 'items') RETURNING id`,
        [box.id, stepIndex + 1, step.title, step.note, step.min, maxOf(step, box.slot_capacity)],
      );
      for (const [optionIndex, item] of ITEMS.filter((i) => i.step === step.key).entries()) {
        await client.query(
          'INSERT INTO builder_step_options (step_id, hamper_item_id, position) VALUES ($1, $2, $3)',
          [row.rows[0]!.id, itemIds.get(item.code), optionIndex + 1],
        );
      }
    }
    lines.push(`create  3 steps and ${ITEMS.length} options on box “${box.name}” (${box.slot_capacity} slots)`);
    changes += 1;
  }
  return { lines, changes };
}

/**
 * Removes only what `applySetup` made: steps whose every option is one of its
 * items, then the items. Anything staff changed or stocked is reported and kept.
 * Orders keep their own copy of what was in the hamper, so none is affected.
 */
export async function rollbackSetup(client: pg.PoolClient): Promise<Report> {
  const lines: string[] = [];
  let changes = 0;

  const steps = await client.query<{ id: string; title: string; name: string; template_id: string }>(
    `SELECT s.id, s.title, t.name, s.template_id
       FROM builder_template_steps s JOIN builder_templates t ON t.id = s.template_id
      WHERE EXISTS (SELECT 1 FROM builder_step_options o WHERE o.step_id = s.id)
        AND NOT EXISTS (
          SELECT 1 FROM builder_step_options o LEFT JOIN hamper_items h ON h.id = o.hamper_item_id
           WHERE o.step_id = s.id AND (h.sku IS NULL OR h.sku NOT LIKE $1))
      ORDER BY t.name, s.position`,
    [`${SKU_PREFIX}%`],
  );
  for (const step of steps.rows) {
    await client.query('DELETE FROM builder_template_steps WHERE id = $1', [step.id]);
    lines.push(`remove  step “${step.title}” from “${step.name}”`);
    changes += 1;
  }

  const items = await client.query<{ id: string; sku: string; stock: number; used: number }>(
    `SELECT h.id, h.sku,
            coalesce((SELECT sum(on_hand_qty) FROM inventory_levels l WHERE l.hamper_item_id = h.id), 0)::int AS stock,
            (SELECT count(*) FROM builder_step_options o WHERE o.hamper_item_id = h.id)::int AS used
       FROM hamper_items h WHERE h.sku LIKE $1 AND h.deleted_at IS NULL ORDER BY h.sku`,
    [`${SKU_PREFIX}%`],
  );
  for (const item of items.rows) {
    if (item.stock > 0 || item.used > 0) {
      lines.push(`keep    item ${item.sku}: ${item.stock > 0 ? `${item.stock} in stock` : 'still used by a box'}`);
      continue;
    }
    await client.query('UPDATE hamper_items SET deleted_at = now(), updated_at = now() WHERE id = $1', [item.id]);
    lines.push(`remove  item ${item.sku}`);
    changes += 1;
  }
  return { lines, changes };
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const rollback = process.argv.includes('--rollback');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const report = await (rollback ? rollbackSetup(client) : applySetup(client));
    print(report.lines.join('\n'));
    // A dry run does the real work and then undoes it, so what it prints is what would happen.
    await client.query(apply ? 'COMMIT' : 'ROLLBACK');
    print(
      apply
        ? `\nDone. ${report.changes} changes saved.`
        : `\nNothing was changed. Add --apply to save these ${report.changes} changes.`,
    );
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  if (apply) await invalidateCatalogueCache();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  } finally {
    await closeDb();
  }
  process.exit();
}
