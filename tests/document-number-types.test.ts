import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const files = (dir: string, ext: string) =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith(ext))
    .sort()
    .map((f) => readFileSync(join(dir, f), 'utf8'));

// Every contact and bulk-order enquiry failed because the code asked for a 'lead' number
// and the database only allowed the other document types.
describe('document numbers', () => {
  it('only uses document types the database allows', () => {
    const constraint = files('src/db/migrations', '.sql')
      .flatMap((sql) => [...sql.matchAll(/document_number_series_doc_type_check\s+CHECK \(doc_type IN \(([\s\S]*?)\)\)/g)])
      .at(-1)?.[1];
    const allowed = new Set([...(constraint ?? '').matchAll(/'(\w+)'/g)].map((m) => m[1]));
    const used = new Set(
      files('src/modules', '.ts').flatMap((ts) =>
        [...ts.matchAll(/next_?[dD]ocument_?[nN]umber\((?:tx, )?'(\w+)'/g)].map((m) => m[1]),
      ),
    );
    expect(used).toContain('lead');
    expect([...used].filter((type) => !allowed.has(type))).toEqual([]);
  });
});
