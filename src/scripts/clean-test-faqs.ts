import { db } from '../config/db.js';
import { faqs } from '../db/schema/index.js';
import { or, sql } from 'drizzle-orm';

async function main() {
  console.log('Archiving test and audit FAQs from the production database...');

  const result = await db
    .update(faqs)
    .set({
      status: 'archived',
      deletedAt: new Date(),
    })
    .where(
      or(
        sql`${faqs.question} ILIKE '%audit%'`,
        sql`${faqs.question} ILIKE '%test%'`,
        sql`${faqs.question} ILIKE 'Can I schedule delivery 1%'`
      )
    );

  console.log('Archived test and audit FAQs successfully.', result);
  process.exit(0);
}

main().catch((err) => {
  console.error('Failed to clean test FAQs:', err);
  process.exit(1);
});
