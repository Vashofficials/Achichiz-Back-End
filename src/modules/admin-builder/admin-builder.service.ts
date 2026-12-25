import { NotFoundError, ValidationError } from '../../lib/errors.js';
import * as repo from './admin-builder.repository.js';
import * as hampers from '../hamper/hamper.service.js';
import { invalidateCatalogueCache } from '../catalogue/catalogue.service.js';
import { db, type Tx } from '../../config/db.js';
import type {
  BuilderTemplateDetail,
  BuilderTemplateListQuery,
  BuilderTemplateSummary,
  CreateBuilderTemplateBody,
  UpdateBuilderTemplateBody,
} from './admin-builder.schemas.js';

type TemplateRow = NonNullable<Awaited<ReturnType<typeof repo.findBuilderTemplate>>>;

const toSummary = ({ deletedAt: _deletedAt, ...row }: TemplateRow): BuilderTemplateSummary => ({
  ...row,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

export async function listBuilderTemplates(
  query: BuilderTemplateListQuery,
): Promise<{ items: BuilderTemplateSummary[]; total: number }> {
  const [rows, total] = await Promise.all([repo.listBuilderTemplates(query), repo.countBuilderTemplates(query)]);
  return { items: rows.map(toSummary), total };
}

export async function getBuilderTemplate(id: string): Promise<BuilderTemplateDetail> {
  const row = await repo.findBuilderTemplate(id);
  const def = row ? (await hampers.loadDefinitions([id])).get(id) : undefined;
  if (!row || !def) throw new NotFoundError('Builder template', id);

  const rawById = new Map((await repo.findRawOptions(id)).map((o) => [o.id, o]));
  return {
    ...toSummary(row),
    setupProblems: hampers.setupProblems(def),
    steps: def.steps.map(({ templateId: _templateId, ...step }) => ({
      ...step,
      options: def.options
        .filter((o) => o.stepId === step.id)
        .map((o) => {
          const raw = rawById.get(o.id);
          return {
            id: o.id,
            hamperItemId: o.hamperItemId,
            variantId: o.variantId,
            packagingId: o.packagingId,
            label: raw?.label ?? null,
            pricePaise: raw?.pricePaise ?? null,
            weightGrams: raw?.weightGrams ?? null,
            slotsUsed: o.slotsUsed,
            position: o.position,
            isAvailable: raw?.isAvailable ?? false,
            resolved: {
              sku: o.sku,
              label: o.label,
              pricePaise: o.pricePaise,
              weightGrams: o.weightGrams,
              imageUrl: o.imageUrl,
              availableQty: o.availableQty,
              offered: o.offered,
            },
          };
        }),
    })),
  };
}

/**
 * A box may be saved half-finished as a draft. It may not be live with rules no
 * shopper can satisfy, so the same check the website uses runs inside the
 * transaction and undoes the save.
 */
async function assertPublishable(id: string, tx: Tx): Promise<void> {
  const def = (await hampers.loadDefinitions([id], tx)).get(id);
  if (!def?.box.offered) return;
  const problems = hampers.setupProblems(def);
  if (problems.length === 0) return;
  throw new ValidationError(`This box cannot go live yet. ${problems.join(' ')}`, {
    issues: problems.map((message) => ({ path: 'steps', code: 'custom', message })),
  });
}

export async function createBuilderTemplate(body: CreateBuilderTemplateBody): Promise<BuilderTemplateDetail> {
  const { steps, ...values } = body;
  const id = await db.transaction(async (tx) => {
    const newId = await repo.insertBuilderTemplate(values, tx);
    await repo.syncSteps(newId, steps, tx);
    await assertPublishable(newId, tx);
    return newId;
  });
  await invalidateCatalogueCache();
  return getBuilderTemplate(id);
}

export async function updateBuilderTemplate(
  id: string,
  body: UpdateBuilderTemplateBody,
): Promise<BuilderTemplateDetail> {
  const { steps, ...values } = body;
  await db.transaction(async (tx) => {
    if (!(await repo.findBuilderTemplate(id, tx))) throw new NotFoundError('Builder template', id);
    await repo.updateBuilderTemplate(id, values, tx);
    if (steps) await repo.syncSteps(id, steps, tx);
    await assertPublishable(id, tx);
  });
  await invalidateCatalogueCache();
  return getBuilderTemplate(id);
}

export async function deleteBuilderTemplate(id: string): Promise<void> {
  if (!(await repo.softDeleteBuilderTemplate(id))) throw new NotFoundError('Builder template', id);
  await invalidateCatalogueCache();
}
