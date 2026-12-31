import { and, asc, count, eq, ilike, inArray, isNull, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { db, type Executor, type Tx } from '../../config/db.js';
import { builderStepOptions, builderTemplates, builderTemplateSteps } from '../../db/schema/index.js';
import type { BuilderStepInput, BuilderTemplateListQuery } from './admin-builder.schemas.js';

export type BuilderTemplateValues = Partial<typeof builderTemplates.$inferInsert>;

const listWhere = (query: BuilderTemplateListQuery): SQL | undefined =>
  and(
    isNull(builderTemplates.deletedAt),
    query.status ? eq(builderTemplates.status, query.status) : undefined,
    query.q
      ? or(ilike(builderTemplates.name, `%${query.q}%`), ilike(builderTemplates.handle, `%${query.q}%`))
      : undefined,
  );

export async function listBuilderTemplates(query: BuilderTemplateListQuery) {
  return db
    .select()
    .from(builderTemplates)
    .where(listWhere(query))
    .orderBy(asc(builderTemplates.position), asc(builderTemplates.name))
    .limit(query.perPage)
    .offset((query.page - 1) * query.perPage);
}

export async function countBuilderTemplates(query: BuilderTemplateListQuery): Promise<number> {
  const [row] = await db.select({ count: count() }).from(builderTemplates).where(listWhere(query));
  return row?.count ?? 0;
}

export async function findBuilderTemplate(id: string, exec: Executor = db) {
  const [row] = await exec
    .select()
    .from(builderTemplates)
    .where(and(eq(builderTemplates.id, id), isNull(builderTemplates.deletedAt)))
    .limit(1);
  return row ?? null;
}

export async function findRawOptions(templateId: string, exec: Executor = db) {
  return exec
    .select({ option: builderStepOptions })
    .from(builderStepOptions)
    .innerJoin(builderTemplateSteps, eq(builderTemplateSteps.id, builderStepOptions.stepId))
    .where(eq(builderTemplateSteps.templateId, templateId))
    .orderBy(asc(builderStepOptions.position))
    .then((rows) => rows.map((r) => r.option));
}

export async function insertBuilderTemplate(
  values: typeof builderTemplates.$inferInsert,
  tx: Tx,
): Promise<string> {
  const [row] = await tx.insert(builderTemplates).values(values).returning({ id: builderTemplates.id });
  if (!row) throw new Error('builder template insert returned no row');
  return row.id;
}

export async function updateBuilderTemplate(id: string, values: BuilderTemplateValues, tx: Tx): Promise<void> {
  await tx
    .update(builderTemplates)
    .set({ ...values, updatedAt: new Date() })
    .where(eq(builderTemplates.id, id));
}

/**
 * Make the stored steps match `steps`, keeping the ids of rows that stay.
 *
 * Shoppers' carts refer to options by id. Deleting and re-inserting every row,
 * which is what this did before, would turn each saved hamper into "no longer
 * available" whenever staff fixed a typo.
 *
 * An id that does not belong to this box is treated as new, so a payload can
 * never move another box's step.
 */
export async function syncSteps(templateId: string, steps: readonly BuilderStepInput[], tx: Tx): Promise<void> {
  const current = await tx
    .select({ id: builderTemplateSteps.id })
    .from(builderTemplateSteps)
    .where(eq(builderTemplateSteps.templateId, templateId));
  const ownSteps = new Set(current.map((s) => s.id));
  const ownOptions = new Set((await findRawOptions(templateId, tx)).map((o) => o.id));

  const keptSteps = steps.flatMap((s) => (s.id && ownSteps.has(s.id) ? [s.id] : []));
  await tx
    .delete(builderTemplateSteps)
    .where(
      and(
        eq(builderTemplateSteps.templateId, templateId),
        keptSteps.length > 0 ? notInArray(builderTemplateSteps.id, keptSteps) : undefined,
      ),
    );

  // (template_id, position) is unique and not deferrable, so swapping two steps needs the
  // old positions out of the way first.
  if (keptSteps.length > 0) {
    await tx
      .update(builderTemplateSteps)
      .set({ position: sql`${builderTemplateSteps.position} + 10000` })
      .where(inArray(builderTemplateSteps.id, keptSteps));
  }

  const keptOptions = steps.flatMap((s) => s.options.flatMap((o) => (o.id && ownOptions.has(o.id) ? [o.id] : [])));
  if (keptSteps.length > 0) {
    await tx
      .delete(builderStepOptions)
      .where(
        and(
          inArray(builderStepOptions.stepId, keptSteps),
          keptOptions.length > 0 ? notInArray(builderStepOptions.id, keptOptions) : undefined,
        ),
      );
  }

  for (const step of steps) {
    const values = {
      position: step.position,
      title: step.title,
      note: step.note || null,
      minChoices: step.minChoices,
      maxChoices: step.maxChoices,
      stepKind: step.stepKind,
    };
    let stepId = step.id && ownSteps.has(step.id) ? step.id : undefined;
    if (stepId) {
      await tx.update(builderTemplateSteps).set(values).where(eq(builderTemplateSteps.id, stepId));
    } else {
      const [row] = await tx
        .insert(builderTemplateSteps)
        .values({ ...values, templateId })
        .returning({ id: builderTemplateSteps.id });
      if (!row) throw new Error('builder step insert returned no row');
      stepId = row.id;
    }

    for (const option of step.options) {
      const optionValues = {
        stepId,
        hamperItemId: option.hamperItemId ?? null,
        variantId: option.variantId ?? null,
        packagingId: option.packagingId ?? null,
        label: option.label ?? null,
        pricePaise: option.pricePaise ?? null,
        weightGrams: option.weightGrams ?? null,
        slotsUsed: option.slotsUsed,
        position: option.position,
        isAvailable: option.isAvailable,
      };
      if (option.id && ownOptions.has(option.id)) {
        await tx.update(builderStepOptions).set(optionValues).where(eq(builderStepOptions.id, option.id));
      } else {
        await tx.insert(builderStepOptions).values(optionValues);
      }
    }
  }
}

export async function softDeleteBuilderTemplate(id: string): Promise<boolean> {
  const rows = await db
    .update(builderTemplates)
    .set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(builderTemplates.id, id), isNull(builderTemplates.deletedAt)))
    .returning({ id: builderTemplates.id });
  return rows.length > 0;
}
