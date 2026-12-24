import { defineConfig } from 'drizzle-kit';

/**
 * `generate` only — never `push` outside a local machine.
 *
 * `push` diffs and applies straight to the database with no reviewable artifact,
 * which is fine for a scratch DB and a disaster on anything with data in it.
 * Migrations here are generated SQL, committed, reviewed in the PR, and applied
 * by an explicit pre-deploy job (never at app boot — N instances would race).
 */
export default defineConfig({
  schema: './src/db/schema/index.ts',
  out: './src/db/migrations',
  dialect: 'postgresql',
  dbCredentials: {
    // No fallback credentials here: this file is public. `generate` needs no live DB.
    url: process.env.DATABASE_URL ?? 'postgres://localhost:5432/achichiz',
  },
  verbose: true,
  strict: true,
});
