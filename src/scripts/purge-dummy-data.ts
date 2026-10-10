import { pool, closeDb } from '../config/db.js';

async function main() {
  console.log('=== PURGING DUMMY & QA TEST DATA FROM DATABASE ===\n');

  // 1. Purge QA & duplicate test testimonials
  const testTestimonials = await pool.query(`
    DELETE FROM testimonials 
    WHERE author_name ILIKE '%qa%' 
       OR author_name ILIKE '%api demo%' 
       OR author_name ~ '[0-9]{5,}'
       OR quote ILIKE '%qa%'
    RETURNING id, author_name;
  `);
  console.log(`Deleted ${testTestimonials.rowCount} dummy/QA test testimonials:`);
  console.log(testTestimonials.rows);

  // 2. Purge dummy test content pages
  const testPages = await pool.query(`
    DELETE FROM content_pages 
    WHERE title ILIKE '%zztest%' 
       OR slug ILIKE '%zztest%' 
       OR slug ~ '[0-9]{5,}'
    RETURNING id, title, slug;
  `);
  console.log(`\nDeleted ${testPages.rowCount} dummy/test content pages:`);
  console.log(testPages.rows);

  // 3. Purge dummy test coupons
  const testCoupons = await pool.query(`
    DELETE FROM coupons 
    WHERE code ~ '^FESTIVE[0-9]{5,}$' 
       OR code ILIKE '%test%'
    RETURNING id, code;
  `);
  console.log(`\nDeleted ${testCoupons.rowCount} dummy/test coupons:`);
  console.log(testCoupons.rows);

  // 4. Purge dummy staff user accounts
  const testStaff = await pool.query(`
    DELETE FROM staff_users 
    WHERE email = 'admin@example.com' 
       OR email LIKE '%@example.test'
    RETURNING id, email, full_name;
  `);
  console.log(`\nDeleted ${testStaff.rowCount} dummy staff accounts:`);
  console.log(testStaff.rows);

  // 5. Purge any test FAQs that might remain
  const testFaqs = await pool.query(`
    DELETE FROM faqs 
    WHERE question ILIKE '%audit%' 
       OR question ILIKE '%test%'
       OR question ILIKE 'Can I schedule delivery 1%'
    RETURNING id, question;
  `);
  console.log(`\nDeleted ${testFaqs.rowCount} test FAQs:`);
  console.log(testFaqs.rows);

  console.log('\n=== DATABASE PURGE COMPLETE ===');
  await closeDb();
  process.exit(0);
}

main().catch((err) => {
  console.error('Purge error:', err);
  process.exit(1);
});
