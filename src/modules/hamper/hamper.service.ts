/**
 * Build Your Own Hamper: loads a box with its steps and options, and runs the
 * rules over it. The cart, the checkout and the storefront catalogue call this
 * rather than each other's queries.
 */

import { createHash } from 'node:crypto';
import { NotFoundError, UnprocessableError } from '../../lib/errors.js';
import type { Executor } from '../../config/db.js';
import * as repo from './hamper.repository.js';
import {
  boxDisplayName,
  boxSetupProblems,
  evaluateHamper,
  itemKeyOf,
  normaliseSelections,
  type HamperBox,
  type HamperEvaluation,
  type HamperOption,
  type HamperSelection,
  type HamperStep,
} from './hamper.rules.js';
import { hamperSnapshot, type CartHamper, type HamperSnapshot } from './hamper.schemas.js';

export type HamperDefinition = {
  box: HamperBox;
  steps: HamperStep[];
  options: HamperOption[];
};

async function definitionsFor(boxes: readonly HamperBox[], exec?: Executor): Promise<HamperDefinition[]> {
  const steps = await repo.findSteps(
    boxes.map((b) => b.id),
    exec,
  );
  const options = await repo.findOptions(
    steps.map((s) => s.id),
    exec,
  );
  return boxes.map((box) => {
    const own = steps.filter((s) => s.templateId === box.id);
    const ids = new Set(own.map((s) => s.id));
    return { box, steps: own, options: options.filter((o) => ids.has(o.stepId)) };
  });
}

/** Boxes by id, whatever their status: a cart may hold one that was archived since. */
export async function loadDefinitions(
  templateIds: readonly string[],
  exec?: Executor,
): Promise<Map<string, HamperDefinition>> {
  const defs = await definitionsFor(await repo.findBoxesByIds([...new Set(templateIds)], exec), exec);
  return new Map(defs.map((d) => [d.box.id, d]));
}

/**
 * Boxes a shopper can actually buy: live, with a size, and with steps whose
 * minimums fit in them. A half-configured box is not listed at all, because the
 * alternative is offering something that can only fail at the last click.
 */
export async function loadSellableDefinitions(): Promise<HamperDefinition[]> {
  const defs = await definitionsFor(await repo.findBoxes(repo.liveBox));
  return defs.filter((d) => setupProblems(d).length === 0);
}

export const setupProblems = (def: HamperDefinition): string[] =>
  boxSetupProblems(
    def.box,
    def.steps.map((s) => ({ ...s, options: def.options.filter((o) => o.stepId === s.id) })),
  );

export const evaluate = (
  def: HamperDefinition,
  selections: readonly HamperSelection[],
  quantity: number,
): HamperEvaluation => evaluateHamper({ ...def, selections, quantity });

/**
 * Load and check in one go, for a write. Every problem is reported at once with
 * the option it is about, so the page can mark the item instead of guessing.
 */
export async function requireValidHamper(
  templateId: string,
  selections: readonly HamperSelection[],
  quantity: number,
): Promise<{ def: HamperDefinition; evaluation: HamperEvaluation }> {
  const def = (await loadDefinitions([templateId])).get(templateId);
  if (!def) {
    throw new NotFoundError('Hamper box', undefined, {
      message: 'This hamper box is no longer available. Please choose another box.',
      context: { templateId },
    });
  }
  const evaluation = evaluate(def, selections, quantity);
  assertNoIssues(evaluation, { templateId });
  return { def, evaluation };
}

export function assertNoIssues(evaluation: HamperEvaluation, context: Record<string, unknown>): void {
  const first = evaluation.issues[0];
  if (!first) return;
  throw new UnprocessableError(first.message, first.code, {
    issues: evaluation.issues.map((i) => ({
      path: i.optionId ? `selections.${i.optionId}` : i.stepId ? `steps.${i.stepId}` : 'hamper',
      code: i.code,
      message: i.message,
    })),
    context: { ...context, codes: evaluation.issues.map((i) => i.code) },
  });
}

/* --------------------------------------------------------------- identity */

/**
 * Two hampers are one cart line only when the box, every item, every quantity
 * and the card text match. Change any of them and it is a different line.
 */
export function hamperLineKey(
  templateId: string,
  selections: readonly HamperSelection[],
  personalisation: Record<string, string> | null | undefined,
): string {
  const chosen = normaliseSelections(selections)
    .map((s) => `${s.optionId}×${s.quantity}`)
    .join(',');
  const card = Object.entries(personalisation ?? {})
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('|');
  return createHash('sha256').update(`hamper\x00${templateId}\x00${chosen}\x00${card}`).digest('hex').slice(0, 32);
}

/** What `cart_lines.builder_config` holds. Labels are the server's, never the client's. */
export type StoredHamperConfig = { selections: HamperSelection[] };

export const toStoredConfig = (evaluation: HamperEvaluation): StoredHamperConfig => ({
  selections: evaluation.components.map((c) => ({
    optionId: c.option.id,
    quantity: c.quantity,
    label: c.option.label,
  })),
});

export function readStoredConfig(value: unknown): HamperSelection[] {
  const raw = (value as { selections?: unknown } | null)?.selections;
  if (!Array.isArray(raw)) return [];
  return (raw as Partial<HamperSelection>[]).flatMap((s) =>
    typeof s?.optionId === 'string' && Number.isInteger(s.quantity) && (s.quantity as number) > 0
      ? [{ optionId: s.optionId, quantity: s.quantity as number, label: s.label }]
      : [],
  );
}

/* ----------------------------------------------------------------- stock */

/** Every stock item one hamper takes, the box included when its stock is counted. */
export function stockNeeds(def: HamperDefinition, evaluation: HamperEvaluation): { itemKey: string; quantity: number }[] {
  const needs = evaluation.components.map((c) => ({ itemKey: itemKeyOf(c.option), quantity: c.quantity }));
  if (def.box.packagingId) needs.push({ itemKey: `packaging:${def.box.packagingId}`, quantity: 1 });
  return needs;
}

/* ------------------------------------------------------------- snapshots */

export function toSnapshot(def: HamperDefinition, evaluation: HamperEvaluation): HamperSnapshot {
  return {
    templateId: def.box.id,
    templateHandle: def.box.handle,
    boxName: boxDisplayName(def.box.name),
    boxImageUrl: def.box.imageUrl,
    boxPricePaise: def.box.basePricePaise,
    slotCapacity: def.box.slotCapacity,
    slotsUsed: evaluation.slotsUsed,
    itemCount: evaluation.itemCount,
    productWeightGrams: evaluation.productWeightGrams,
    packedWeightGrams: evaluation.packedWeightGrams,
    components: evaluation.components.map((c) => ({
      optionId: c.option.id,
      itemKey: itemKeyOf(c.option),
      stepTitle: c.step.title,
      sku: c.option.sku,
      label: c.option.label,
      packSize: c.option.packSize,
      imageUrl: c.option.imageUrl,
      quantity: c.quantity,
      slotsUsed: c.slotsUsed,
      unitPricePaise: c.unitPricePaise,
      weightGrams: c.option.weightGrams,
    })),
  };
}

export function toCartHamper(def: HamperDefinition, evaluation: HamperEvaluation): CartHamper {
  const snapshot = toSnapshot(def, evaluation);
  return {
    ...snapshot,
    components: snapshot.components.map((c, i) => ({ ...c, available: evaluation.components[i]?.available ?? false })),
    issues: evaluation.issues,
  };
}

/** Reads `order_lines.builder_config` back. Null for an ordinary product line. */
export function readSnapshot(value: unknown): HamperSnapshot | null {
  if (value === null || value === undefined) return null;
  const parsed = hamperSnapshot.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export const hamperTitle = (boxName: string): string => `Custom Hamper: ${boxDisplayName(boxName)}`;
export const hamperSku = (handle: string): string => `HAMPER-${handle.toUpperCase()}`;
