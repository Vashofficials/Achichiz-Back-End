import { pool, closeDb } from '../config/db.js';

async function main() {
  console.log('--- Checking for dummy / test data across all tables ---');
  
  const queries = [
    { name: 'all testimonials', sql: `SELECT id, author_name, quote, status FROM testimonials;` },
  ];

  for (const q of queries) {
    try {
      const res = await pool.query(q.sql);
      console.log(`[${q.name}]: ${res.rowCount} row(s)`);
      if (res.rowCount && res.rowCount > 0 && res.rowCount <= 20) {
        console.log(JSON.stringify(res.rows, null, 2));
      }
    } catch (err: any) {
      console.log(`[${q.name}]: Error - ${err.message}`);
    }
  }

  await closeDb();
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
