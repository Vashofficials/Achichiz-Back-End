/**
 * The generic resource service — the whole of admin CRUD, once.
 *
 * Two boundaries are enforced here rather than at the edge:
 *
 *  1. **Allowlists.** `?q=`, `?sort=`, `?fields=` and every `filter[...]` key are
 *     matched against the descriptor before anything touches a query. See
 *     `resource.filters.ts` — nothing in this module builds SQL from a string.
 *  2. **Bulk-action permissions.** A route can only declare ONE `(module, action)`
 *     pair, but `POST /{slug}/bulk` dispatches actions of different severities:
 *     "Publish" is an `edit`, "Archive" is a `delete`. The route asks for `edit`
 *     and the action's own `requires` is checked against the caller's grants
 *     here — so a Content Manager can publish an FAQ and an Operations Manager,
 *     who has `content:view` only, cannot.
 */

import { randomBytes } from 'node:crypto';
import { BadRequestError, ForbiddenError, NotFoundError, ValidationError } from '../../lib/errors.js';
import { offsetOf, type ListQuery } from '../../lib/pagination.js';
import { permissionKey, type Action } from '../../lib/rbac-matrix.js';
import * as repo from './admin-resources.repository.js';
import { publishField, writableFields } from './resource.fields.js';
import {
  boundedPerPage,
  compileOrderBy,
  compileProjection,
  compileWhere,
  extractRawFilters,
  parseSortTerms,
} from './resource.filters.js';
import { RESOURCES } from './resource.registry.js';
import { invalidateCatalogueCache } from '../catalogue/catalogue.service.js';
import { invalidateContentCache } from '../content/content.service.js';

/** Resources whose rows feed cached storefront catalogue reads. */
const STOREFRONT_CACHED_MODULES = new Set<string>(['catalogue', 'inventory']);

async function afterWrite(descriptor: ResourceDescriptor): Promise<void> {
  // A published review changes the stars shown with its product.
  if (STOREFRONT_CACHED_MODULES.has(descriptor.module) || descriptor.slug === 'reviews')
    await invalidateCatalogueCache();
  if (descriptor.module === 'content') await invalidateContentCache();
}
import type { BulkResultResponse, ResourceSchemaResponse } from './admin-resources.schemas.js';
import type { FieldSpec, ResourceDescriptor, ResourceRow } from './resource.types.js';
import type { StaffAuth } from '../../lib/openapi/define-route.js';

/** The RBAC action each operation asks for. Same table for every resource. */
export const OPERATION_ACTIONS = {
  list: 'view',
  read: 'view',
  schema: 'view',
  create: 'create',
  update: 'edit',
  delete: 'delete',
  bulk: 'edit',
} as const satisfies Record<string, Action>;

export type ResourceListQuery = ListQuery & {
  dir?: 'asc' | 'desc' | undefined;
  fields?: string | undefined;
  withFilterOptions?: 'true' | 'false' | undefined;
};

/* ------------------------------------------------------------ coercion */

const fieldMap = (descriptor: ResourceDescriptor): Map<string, FieldSpec> =>
  new Map(descriptor.fields.map((f) => [f.key, f]));

const STATE_CODE_MAP: Record<string, string> = {
  UP: '09',
  'UTTAR PRADESH': '09',
  DL: '07',
  DELHI: '07',
  MH: '27',
  MAHARASHTRA: '27',
  KA: '29',
  KARNATAKA: '29',
  TN: '33',
  'TAMIL NADU': '33',
  HR: '06',
  HARYANA: '06',
  RJ: '08',
  RAJASTHAN: '08',
  UK: '05',
  UTTARAKHAND: '05',
  MP: '23',
  'MADHYA PRADESH': '23',
  GJ: '24',
  GUJARAT: '24',
  WB: '19',
  'WEST BENGAL': '19',
  BR: '10',
  BIHAR: '10',
  PB: '03',
  PUNJAB: '03',
  CH: '04',
  CHANDIGARH: '04',
  TS: '36',
  TELANGANA: '36',
  AP: '37',
  'ANDHRA PRADESH': '37',
  KL: '32',
  KERALA: '32',
};

function normalizeStateCode(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d{2}$/.test(trimmed)) return trimmed;
  const upper = trimmed.toUpperCase();
  const mapped = STATE_CODE_MAP[upper];
  if (mapped) return mapped;
  // Unknown names used to reach a char(2) column and surface as a 500.
  throw new ValidationError('1 field is invalid.', {
    issues: [
      {
        path: 'stateCode',
        code: 'invalid_value',
        message: 'Use the two-digit GST state code (for example 09 for Uttar Pradesh) or the state name.',
      },
    ],
  });
}

/**
 * JSON → a value the driver can bind.
 *
 * Only `datetime` needs work: a `timestamptz` column wants a Date, and handing
 * it an ISO string relies on Postgres's parser agreeing with JavaScript's about
 * a value the client typed. `date` columns are the opposite — they want the
 * `YYYY-MM-DD` string, because constructing a Date from one and sending it back
 * shifts the day in any timezone west of UTC.
 */
function toDbValue(value: unknown, field: FieldSpec | undefined): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  if (field?.key === 'stateCode') return normalizeStateCode(value);
  if (field?.kind === 'datetime' && typeof value === 'string') return new Date(value);
  return value;
}

function toDbPatch(descriptor: ResourceDescriptor, body: Record<string, unknown>): Record<string, unknown> {
  const fields = fieldMap(descriptor);
  const writable = new Set(writableFields(descriptor).map((f) => f.key));
  const patch: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(body)) {
    // The zod body is strict, so this is belt-and-braces: a field that became
    // readOnly after a client shipped must not silently keep writing.
    if (!writable.has(key) || !descriptor.columns[key]) continue;
    patch[key] = toDbValue(value, fields.get(key));
  }
  
  if (descriptor.baseSet) {
    Object.assign(patch, descriptor.baseSet);
  }

  // Segments: the console sends the rule as typed text; the column is jsonb.
  if (descriptor.slug === 'segments' && typeof patch.rule === 'string') {
    patch.ruleText = patch.rule;
    patch.rule = { kind: 'text', expression: patch.rule };
  }

  if (descriptor.slug === 'coupons') {
    if (typeof patch.code === 'string') {
      patch.code = patch.code.toUpperCase().trim();
    }
    if (patch.maxDiscountPaise === 0 || patch.maxDiscountPaise === undefined) {
      patch.maxDiscountPaise = null;
    }
    const type = patch.discountType as string | undefined;
    if (type === 'percent') {
      patch.discountPaise = null;
      patch.bogoBuyQty = null;
      patch.bogoGetQty = null;
      patch.freeGiftVariantId = null;
    } else if (type === 'flat') {
      patch.discountBp = null;
      patch.bogoBuyQty = null;
      patch.bogoGetQty = null;
      patch.freeGiftVariantId = null;
    } else if (type === 'free_shipping') {
      patch.discountBp = null;
      patch.discountPaise = null;
      patch.maxDiscountPaise = null;
      patch.bogoBuyQty = null;
      patch.bogoGetQty = null;
      patch.freeGiftVariantId = null;
    } else if (type === 'bogo') {
      patch.discountBp = null;
      patch.discountPaise = null;
      patch.freeGiftVariantId = null;
      if (patch.bogoBuyQty === null || patch.bogoBuyQty === undefined) patch.bogoBuyQty = 1;
      if (patch.bogoGetQty === null || patch.bogoGetQty === undefined) patch.bogoGetQty = 1;
    } else if (type === 'free_gift') {
      patch.discountBp = null;
      patch.bogoBuyQty = null;
      patch.bogoGetQty = null;
    }
  }

  return patch;
}

/**
 * Server-issued values for NOT NULL columns the console never sends.
 *
 * Without these, creating a lead, corporate account, quotation or shipping rule
 * from the console always failed with "lead_no is required." (or similar), a
 * column the form has no input for. Document numbers are issued here, not typed.
 */
async function applyCreateDefaults(descriptor: ResourceDescriptor, patch: Record<string, unknown>): Promise<void> {
  const shortRef = (prefix: string) => {
    const d = new Date();
    const ymd = `${String(d.getUTCFullYear()).slice(2)}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
    return `${prefix}-${ymd}-${randomBytes(3).toString('hex').toUpperCase()}`;
  };
  switch (descriptor.slug) {
    case 'leads':
      if (!patch.leadNo) patch.leadNo = shortRef('LEAD');
      break;
    case 'corporate-accounts':
      if (!patch.accountNo) patch.accountNo = shortRef('CORP');
      break;
    case 'quotations':
      if (!patch.quotationNo) patch.quotationNo = await repo.nextQuotationNumber();
      break;
    case 'shipping-rules':
      // Checkout does not evaluate shipping_rules yet (see checkout.pricing.ts), so the
      // executable DSL has nothing to run against. Keep the typed condition as data.
      if (patch.conditions === undefined) patch.conditions = { kind: 'text', text: patch.conditionText ?? null };
      break;
  }
}

/* ---------------------------------------------------------------- list */

export async function listRows(
  descriptor: ResourceDescriptor,
  query: ResourceListQuery,
  rawQuery: Record<string, unknown>,
): Promise<{
  items: ResourceRow[];
  total: number;
  page: number;
  perPage: number;
  filters: Record<string, string[]>;
}> {
  const perPage = boundedPerPage(query.perPage, descriptor);
  const filters = extractRawFilters(rawQuery);
  const where = compileWhere(descriptor, filters, query.q);
  const orderBy = compileOrderBy(descriptor, parseSortTerms(query.sort, descriptor, query.dir));
  const projection = compileProjection(descriptor, query.fields, descriptor.listColumns);

  const { rows, total } = await repo.list(descriptor, {
    projection,
    where,
    orderBy,
    limit: perPage,
    offset: offsetOf(query.page, perPage),
  });

  return {
    // One extra query for the whole page, not one per row — see `enrich`.
    items: descriptor.enrich ? await descriptor.enrich(rows) : rows,
    total,
    page: query.page,
    perPage,
    filters: await filterOptions(descriptor, query.withFilterOptions === 'true'),
  };
}

/**
 * Option lists for the filter dropdowns.
 *
 * Static enum options are free. Anything else costs a `SELECT DISTINCT` per
 * filter, so it is opt-in — the console should ask on screen mount, not on every
 * keystroke.
 */
async function filterOptions(
  descriptor: ResourceDescriptor,
  includeDynamic: boolean,
): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};

  for (const filter of descriptor.filterable) {
    if (filter.options && filter.options.length > 0) {
      out[filter.key] = [...filter.options];
      continue;
    }
    if (!includeDynamic || filter.valueKind !== 'string') continue;
    if (!descriptor.columns[filter.key]) continue;
    out[filter.key] = await repo.distinctValues(descriptor, filter.key, 100);
  }

  return out;
}

/* ---------------------------------------------------------------- read */

export async function readRow(
  descriptor: ResourceDescriptor,
  id: string,
  fields: string | undefined,
): Promise<ResourceRow> {
  const projection = compileProjection(
    descriptor,
    fields,
    descriptor.detailColumns ?? Object.keys(descriptor.columns),
  );
  const row = await repo.findById(descriptor, id, projection);
  if (!row) throw new NotFoundError(descriptor.name.singular, id);
  // The detail screen needs the same derived fields the list shows, or the
  // product name would vanish the moment you opened a variant.
  return descriptor.enrich ? ((await descriptor.enrich([row]))[0] ?? row) : row;
}

/* -------------------------------------------------------------- create */

export async function createRow(
  descriptor: ResourceDescriptor,
  body: Record<string, unknown>,
): Promise<ResourceRow> {
  // Refused before touching the database, so the caller gets the real reason
  // rather than a not-null violation naming a column they cannot send.
  if (descriptor.createUnsupported) {
    throw new BadRequestError(descriptor.createUnsupported);
  }

  const patch = toDbPatch(descriptor, body);
  await applyCreateDefaults(descriptor, patch);

  if (descriptor.slug === 'gift-cards') {
    const crypto = await import('crypto');
    const rawCode = `ACHI-${crypto.randomBytes(2).toString('hex').toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const hash = crypto.createHash('sha256').update(rawCode).digest('hex');
    patch.code_hash = hash;
    patch.code_last4 = rawCode.slice(-4);
    if (!patch.balance_paise && patch.initial_value_paise) {
      patch.balance_paise = patch.initial_value_paise;
    }
  }

  if (Object.keys(patch).length === 0) {
    throw new BadRequestError(`Nothing to create — no writable field was supplied.`);
  }
  descriptor.beforeSave?.(body);
  const id = await repo.insertRow(descriptor, patch);
  if (descriptor.afterSave) await descriptor.afterSave(id, body);
  await afterWrite(descriptor);
  return readRow(descriptor, id, undefined);
}

/* -------------------------------------------------------------- update */

/**
 * PATCH, not PUT.
 *
 * The console's form only ever submits the fields it rendered, which is a subset
 * derived from the descriptor — it has never had the whole row to replace.
 */
export async function updateRow(
  descriptor: ResourceDescriptor,
  id: string,
  body: Record<string, unknown>,
): Promise<ResourceRow> {
  descriptor.beforeSave?.(body);
  const patch = toDbPatch(descriptor, body);
  if (Object.keys(patch).length === 0) {
    throw new BadRequestError('Nothing to change — no writable field was supplied.');
  }
  // Hooks that derive side-tables from a column need the value being replaced
  // (e.g. product category links), so capture it before the write.
  const previous = descriptor.afterSave
    ? await readRow(descriptor, id, undefined).catch(() => undefined)
    : undefined;
  const changed = await repo.updateRow(descriptor, id, patch);
  if (!changed) throw new NotFoundError(descriptor.name.singular, id);
  if (descriptor.afterSave) await descriptor.afterSave(id, body, previous);
  await afterWrite(descriptor);
  return readRow(descriptor, id, undefined);
}

/* -------------------------------------------------------------- delete */

export async function deleteRow(descriptor: ResourceDescriptor, id: string): Promise<void> {
  const { deleted } = await repo.removeRow(descriptor, id);
  if (!deleted) throw new NotFoundError(descriptor.name.singular, id);
  await afterWrite(descriptor);
}

/* ---------------------------------------------------------------- bulk */

export async function runBulkAction(
  descriptor: ResourceDescriptor,
  input: { action: string; ids: string[] },
  auth: StaffAuth,
): Promise<BulkResultResponse> {
  const spec = descriptor.bulkActions.find((a) => a.action === input.action);
  if (!spec) {
    throw new BadRequestError(
      `\`${input.action}\` is not a bulk action on ${descriptor.slug}. ` +
        `Available: ${descriptor.bulkActions.map((a) => a.action).join(', ') || '(none)'}.`,
    );
  }

  // The route could only declare one permission. This is the per-action one.
  const required = permissionKey(descriptor.module, spec.requires);
  if (!auth.permissions.has(required)) {
    throw new ForbiddenError(
      `Your role (${auth.role}) cannot ${spec.requires} ${descriptor.module}, which “${spec.label}” requires.`,
      { context: { required, role: auth.role, action: spec.action } },
    );
  }

  const matched = await repo.existingIds(descriptor, input.ids);
  const updated = await repo.bulkSet(descriptor, matched, spec.set);
  const matchedSet = new Set(matched);
  if (updated > 0) await afterWrite(descriptor);

  return {
    action: spec.action,
    requested: input.ids.length,
    matched: matched.length,
    updated,
    skipped: input.ids.filter((id) => !matchedSet.has(id)),
  };
}

/* -------------------------------------------------------------- schema */

export function describeResource(descriptor: ResourceDescriptor): ResourceSchemaResponse {
  return {
    slug: descriptor.slug,
    title: descriptor.title,
    description: descriptor.description,
    group: descriptor.group,
    module: descriptor.module,
    permissions: { ...OPERATION_ACTIONS },
    columns: Object.keys(descriptor.columns),
    listColumns: [...descriptor.listColumns],
    /** null when the resource can be created; a human reason when it cannot. */
    createUnsupported: descriptor.createUnsupported ?? null,
    fields: descriptor.fields.map(publishField),
    searchable: [...descriptor.searchable],
    sortable: [...descriptor.sortable],
    defaultSort: descriptor.defaultSort,
    defaultPerPage: descriptor.defaultPerPage ?? 25,
    filters: descriptor.filterable.map((f) => ({
      key: f.key,
      label: f.label,
      valueKind: f.valueKind,
      operators: [...f.operators],
      options: f.options ? [...f.options] : null,
    })),
    bulkActions: descriptor.bulkActions.map((a) => ({
      action: a.action,
      label: a.label,
      requires: a.requires,
      destructive: a.destructive ?? false,
      description: a.description ?? null,
    })),
    deleteBehaviour: descriptor.softDeleteColumn ? 'soft' : descriptor.archiveStatus ? 'archived' : 'hard',
  };
}

/** The registry index, filtered to what the caller may actually see. */
export function listRegistry(auth: StaffAuth): {
  slug: string;
  title: string;
  group: string;
  module: ResourceDescriptor['module'];
  basePath: string;
  schemaPath: string;
}[] {
  return RESOURCES.filter((r) => auth.permissions.has(permissionKey(r.module, 'view'))).map((r) => ({
    slug: r.slug,
    title: r.title,
    group: r.group,
    module: r.module,
    basePath: `/v1/admin/${r.slug}`,
    schemaPath: `/v1/admin/${r.slug}/schema`,
  }));
}
