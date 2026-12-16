import type { Modifier, ModifierModifierOption } from '@/types/menu';
import { buildModifierNesting } from '@/lib/modifierNesting';

/**
 * Min/Max selection rules for flat and nested-child modifiers, driven by four
 * toggles (POS column names in brackets — they are swapped against this app's
 * field names, see excelParser/excelExporter):
 *
 *   Multiple   — `multiSelect` [canGuestSelectMoreModifiers]: pick several options
 *   Quantity   — `canGuestSelectMoreModifiers` [multiSelect]: repeat an option
 *   Individual — `limitIndividualModifierSelection` + each join's
 *                `maxQtyPerOption` [maxLimit]: per-option repeat limit
 *   No Max     — `noMaxSelection`
 *
 * | Multiple | Quantity | Individual | Min ceiling  | Max range            | No Max sets Max to |
 * |----------|----------|------------|--------------|----------------------|--------------------|
 * | off      | off      | off        | (hidden: required 1 / optional 0, Max 1, No Max unavailable) |
 * | on       | off      | off        | option count | 1 – option count     | option count       |
 * | either   | on       | off        | none         | 1 – none             | (stored Max)       |
 * | off      | on       | on         | highest      | highest – highest    | highest            |
 * | on       | on       | on         | sum          | highest – sum        | sum                |
 *
 * Min ≤ Max except while No Max is on. Individual requires Quantity. With
 * Individual on, every option needs a limit ≥ 1 — the POS reads a blank/0 limit
 * as "no per-option cap", which the highest/sum bounds can't express.
 *
 * Parent (nested-container) modifiers are out of scope: their Min/Max are
 * exported as-is.
 */

export type ModifierRequirement = 'required' | 'optional' | 'fromMin';

export interface SelectionState {
  multiSelect: boolean;
  canGuestSelectMoreModifiers: boolean;
  limitIndividualModifierSelection: boolean;
  noMaxSelection: boolean;
  minSelector: number;
  maxSelector: number;
}

export interface SelectionContext {
  /** `fromMin`: nested children, whose Required/Optional status follows Min. */
  requirement: ModifierRequirement;
  optionCount: number;
  /** Each option's `maxQtyPerOption`. */
  optionLimits: number[];
}

export interface SelectionBounds {
  limitsVisible: boolean;
  noMaxAvailable: boolean;
  individualAvailable: boolean;
  /** Individual is on and allowed (Quantity on). */
  individualActive: boolean;
  minFloor: number;
  /** Excludes the Min ≤ Max ordering — see `minBoundedByMax`. */
  minCeiling: number;
  maxFloor: number;
  maxCeiling: number;
  /** Value Max takes while No Max is on; null keeps the stored value. */
  noMaxValue: number | null;
  minBoundedByMax: boolean;
}

/** Canonical modifier behavior type. Checks modType first, falls back to isOptional string for legacy data. */
export function getEffectiveModType(mod: Pick<Modifier, 'modType' | 'isOptional'>): 'Required' | 'Push Optional' | 'Optional' {
  if (mod.modType === 'Push Optional' || mod.isOptional === 'Push Optional') return 'Push Optional';
  if (mod.modType === 'Required' || mod.isOptional === 'Required' || mod.isOptional === 'Select one') return 'Required';
  return 'Optional';
}

export const isValidIndividualLimit = (n: number): boolean => Number.isInteger(n) && n >= 1;

const clamp = (value: number, lo: number, hi: number): number =>
  Math.max(lo, Math.min(Number.isFinite(value) ? value : lo, hi));

export function getSelectionBounds(
  state: Pick<SelectionState, 'multiSelect' | 'canGuestSelectMoreModifiers' | 'limitIndividualModifierSelection' | 'noMaxSelection'>,
  ctx: SelectionContext,
): SelectionBounds {
  const multiple = state.multiSelect;
  const quantity = state.canGuestSelectMoreModifiers;
  const individual = quantity && state.limitIndividualModifierSelection;
  const limitsVisible = multiple || quantity;
  const noMax = limitsVisible && state.noMaxSelection;
  const minFloor = ctx.requirement === 'required' ? 1 : 0;

  if (!limitsVisible) {
    return {
      limitsVisible: false,
      noMaxAvailable: false,
      individualAvailable: false,
      individualActive: false,
      minFloor,
      minCeiling: ctx.requirement === 'optional' ? 0 : 1,
      maxFloor: 1,
      maxCeiling: 1,
      noMaxValue: null,
      minBoundedByMax: true,
    };
  }

  const limits = ctx.optionLimits.filter(isValidIndividualLimit);
  const highest = limits.length > 0 ? Math.max(...limits) : 1;
  const sum = limits.reduce((total, n) => total + n, 0);

  let cap: number;
  let maxFloor = 1;
  if (!quantity) {
    cap = ctx.optionCount;
  } else if (!individual) {
    cap = Infinity;
  } else if (!multiple) {
    cap = highest;
    maxFloor = highest;
  } else {
    cap = sum;
    maxFloor = highest;
  }

  return {
    limitsVisible: true,
    noMaxAvailable: true,
    individualAvailable: quantity,
    individualActive: individual,
    minFloor,
    // Optional modifiers must export Min 0 (POS validator).
    minCeiling: ctx.requirement === 'optional' ? 0 : cap,
    maxFloor,
    maxCeiling: Math.max(maxFloor, cap),
    noMaxValue: Number.isFinite(cap) ? Math.max(1, cap) : null,
    minBoundedByMax: !noMax,
  };
}

/** Short hint for the Max field, e.g. "1–4 selections". */
export function describeMaxRange(bounds: SelectionBounds): string {
  if (!Number.isFinite(bounds.maxCeiling)) return 'No upper limit';
  if (bounds.maxFloor === bounds.maxCeiling) return `Max is ${bounds.maxCeiling}`;
  return `${bounds.maxFloor}–${bounds.maxCeiling} selections`;
}

/** Clamp Max into its allowed range (or the No Max value). */
export function resolveMax(maxSelector: number, noMaxSelection: boolean, bounds: SelectionBounds): number {
  if (noMaxSelection && bounds.noMaxAvailable) {
    return bounds.noMaxValue ?? Math.max(1, Number.isFinite(maxSelector) ? maxSelector : 1);
  }
  return clamp(maxSelector, bounds.maxFloor, bounds.maxCeiling);
}

/** Clamp Min into its allowed range given the resolved Max. */
export function resolveMin(minSelector: number, maxSelector: number, bounds: SelectionBounds): number {
  const hi = bounds.minBoundedByMax ? Math.min(bounds.minCeiling, maxSelector) : bounds.minCeiling;
  return clamp(minSelector, bounds.minFloor, hi);
}

export interface NormalizedSelection {
  state: SelectionState;
  optionLimits: number[];
  /** One line per value the POS sheet validation would have rejected. */
  fixes: string[];
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Bring a modifier's selection settings into line with the rules above. */
export function normalizeSelection(state: SelectionState, ctx: SelectionContext): NormalizedSelection {
  const fixes: string[] = [];
  const next: SelectionState = { ...state };
  let optionLimits = [...ctx.optionLimits];

  if (next.limitIndividualModifierSelection && !next.canGuestSelectMoreModifiers) {
    next.limitIndividualModifierSelection = false;
    fixes.push('Individual limits need Quantity on, so Individual was turned off');
  }
  if (next.noMaxSelection && !next.multiSelect && !next.canGuestSelectMoreModifiers) {
    next.noMaxSelection = false;
    fixes.push('No Max needs Multiple or Quantity on, so it was turned off');
  }

  if (next.limitIndividualModifierSelection) {
    const invalidCount = optionLimits.filter((n) => !isValidIndividualLimit(n)).length;
    if (invalidCount > 0) {
      // 0 meant "no per-option cap"; the modifier's own Max is what bounded it.
      const valid = optionLimits.filter(isValidIndividualLimit);
      const fill = !next.noMaxSelection && next.maxSelector >= 1
        ? Math.floor(next.maxSelector)
        : (valid.length > 0 ? Math.max(...valid) : 0);
      if (fill >= 1) {
        optionLimits = optionLimits.map((n) => (isValidIndividualLimit(n) ? n : fill));
        fixes.push(`${plural(invalidCount, 'option')} had no individual limit; set to ${fill}`);
      } else {
        next.limitIndividualModifierSelection = false;
        fixes.push('No option had an individual limit, so Individual was turned off');
      }
    }
  }

  const bounds = getSelectionBounds(next, { ...ctx, optionLimits });

  const max = resolveMax(next.maxSelector, next.noMaxSelection, bounds);
  // Under No Max the sheet doesn't check the stored Max, so normalizing it isn't a fix.
  if (max !== next.maxSelector && !next.noMaxSelection) {
    fixes.push(`Max changed from ${next.maxSelector} to ${max}`);
  }
  next.maxSelector = max;

  const min = resolveMin(next.minSelector, max, bounds);
  if (min !== next.minSelector) fixes.push(`Min changed from ${next.minSelector} to ${min}`);
  next.minSelector = min;

  return { state: next, optionLimits, fixes };
}

export interface ModifierSelectionFix {
  modifierId: number;
  modifierName: string;
  fixes: string[];
}

/**
 * Normalize every flat and nested-child modifier. Parent (nested-container)
 * modifiers are passed through untouched.
 */
export function normalizeModifierSelections(
  modifiers: Modifier[],
  modifierModifierOptions: ModifierModifierOption[],
): { modifiers: Modifier[]; modifierModifierOptions: ModifierModifierOption[]; report: ModifierSelectionFix[] } {
  const nesting = buildModifierNesting(modifiers);
  const joinsByModifier = new Map<number, ModifierModifierOption[]>();
  for (const j of modifierModifierOptions) {
    const list = joinsByModifier.get(j.modifierId) ?? [];
    list.push(j);
    joinsByModifier.set(j.modifierId, list);
  }

  const report: ModifierSelectionFix[] = [];
  const limitUpdates = new Map<string, number>();

  const nextModifiers = modifiers.map((m) => {
    if (m.addNested || nesting.parentIds.has(m.id)) return m;
    const joins = joinsByModifier.get(m.id) ?? [];
    const requirement: ModifierRequirement = nesting.nestedIds.has(m.id)
      ? 'fromMin'
      : getEffectiveModType(m) === 'Required' ? 'required' : 'optional';
    const result = normalizeSelection(
      {
        multiSelect: !!m.multiSelect,
        canGuestSelectMoreModifiers: !!m.canGuestSelectMoreModifiers,
        limitIndividualModifierSelection: !!m.limitIndividualModifierSelection,
        noMaxSelection: !!m.noMaxSelection,
        minSelector: Number(m.minSelector) || 0,
        maxSelector: Number(m.maxSelector) || 0,
      },
      { requirement, optionCount: joins.length, optionLimits: joins.map((j) => j.maxQtyPerOption ?? 1) },
    );
    result.optionLimits.forEach((limit, i) => {
      if (limit !== (joins[i].maxQtyPerOption ?? 1)) {
        limitUpdates.set(`${m.id}:${joins[i].modifierOptionId}`, limit);
      }
    });
    if (result.fixes.length > 0) {
      report.push({ modifierId: m.id, modifierName: m.modifierName, fixes: result.fixes });
    }
    const s = result.state;
    const unchanged =
      s.multiSelect === m.multiSelect &&
      s.canGuestSelectMoreModifiers === m.canGuestSelectMoreModifiers &&
      s.limitIndividualModifierSelection === m.limitIndividualModifierSelection &&
      s.noMaxSelection === m.noMaxSelection &&
      s.minSelector === m.minSelector &&
      s.maxSelector === m.maxSelector;
    return unchanged ? m : { ...m, ...s };
  });

  const nextJoins = limitUpdates.size === 0
    ? modifierModifierOptions
    : modifierModifierOptions.map((j) => {
        const limit = limitUpdates.get(`${j.modifierId}:${j.modifierOptionId}`);
        return limit === undefined ? j : { ...j, maxQtyPerOption: limit };
      });

  return { modifiers: nextModifiers, modifierModifierOptions: nextJoins, report };
}

/** One-line toast summary of a normalization report. */
export function summarizeSelectionFixes(report: ModifierSelectionFix[], limit = 3): string {
  const lines = report.slice(0, limit).map((r) => `${r.modifierName || `Modifier ${r.modifierId}`}: ${r.fixes.join('; ')}`);
  if (report.length > limit) lines.push(`and ${plural(report.length - limit, 'more modifier')}`);
  return lines.join('\n');
}
