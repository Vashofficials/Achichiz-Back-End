import { describe, expect, it } from 'vitest';
import { translateConstraintError } from '../src/modules/admin-resources/constraint-errors.js';
import { RESOURCES } from '../src/modules/admin-resources/resource.registry.js';

const domainCheck = { cause: { code: '23514', constraint: 'handle_check' } };

describe('admin resource create gaps found in browser QA', () => {
  it('names the real field when a handle-typed column is not called handle', () => {
    const err = translateConstraintError(domainCheck, 'add-ons') as unknown as { details?: unknown; issues?: unknown };
    expect(JSON.stringify(err)).toContain('Code must be 2');
    expect(JSON.stringify(err)).not.toContain('Sync from Title');
  });

  it('keeps the original handle message for resources whose column is handle', () => {
    const err = translateConstraintError(domainCheck, 'collections');
    expect(JSON.stringify(err)).toContain('Sync from Title');
  });

  it('refuses shipments and gift cards up front instead of failing on a hidden column', () => {
    const bySlug = Object.fromEntries(RESOURCES.map((r) => [r.slug, r]));
    expect(bySlug['shipments']?.createUnsupported).toMatch(/Fulfil/);
    expect(bySlug['gift-cards']?.createUnsupported).toMatch(/gift-card codes/);
  });

  it('exposes the server-issued document numbers as columns so they can be written', () => {
    const bySlug = Object.fromEntries(RESOURCES.map((r) => [r.slug, r]));
    expect(bySlug['corporate-accounts']?.columns['accountNo']).toBeDefined();
    expect(bySlug['quotations']?.columns['quotationNo']).toBeDefined();
    expect(bySlug['leads']?.columns['leadNo']).toBeDefined();
    expect(bySlug['shipping-rules']?.columns['conditions']).toBeDefined();
  });
});
