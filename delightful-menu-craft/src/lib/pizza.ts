/**
 * Pizza (half & half) topping selection, as the AIO platform implements it.
 *
 * Sources (read-only, outside this repo):
 * - android-pos `commons/.../datamodels/menu/modifiers/Modifier.kt:63` — `pizzaSelection`
 *   is marked "not in pos": the Android POS has no side picker. On the POS, halves are
 *   built from nested modifiers (TOPPINGS → WHOLE / H&H → LEFT / RIGHT → toppings), so the
 *   POS preview renders pizza modifiers as ordinary option tiles and never uses this module.
 * - Kiosk (android-pos history, `kiosk/.../adapters/modifier/ModifiersAdapter.kt` before
 *   1cb070f4d1) and online ordering (zeus `FormControlLabelPizzaComponent.tsx`): every topping
 *   is put on exactly one side — left, whole or right. Tapping the topping's current side
 *   removes it; tapping another side moves it. Each topping counts once toward the group's
 *   max, whatever its side.
 * - zeus `MenuFileValidation.ts`: `pizzaSelection` must be FALSE on nested modifiers, so only
 *   a top-level modifier group is a pizza group.
 * - Price: a topping costs its option price on a half or on the whole. The platform doubles
 *   whole toppings only when the group has `isWholeDynamicPricingEnabled`
 *   (zeus `half-and-half-pizza.helper.ts`), a field this app does not model.
 */

export type PizzaSide = 'left' | 'whole' | 'right';

/** Display order of the side buttons, matching online ordering (left, whole, right). */
export const PIZZA_SIDES: readonly PizzaSide[] = ['left', 'whole', 'right'];

export const PIZZA_SIDE_LABELS: Record<PizzaSide, string> = {
  left: 'Left',
  whole: 'Whole',
  right: 'Right',
};

/** optionId -> the side that topping is on, for one pizza modifier group. */
export type PizzaSideMap = Record<number, PizzaSide>;

/** modifierId -> that group's topping sides. */
export type PizzaSelections = Record<number, PizzaSideMap>;

/** A modifier is a pizza group only at the top level (pizzaSelection is invalid on nested ones). */
export function isPizzaGroup(mod: { pizzaSelection: boolean }, isRoot: boolean): boolean {
  return isRoot && mod.pizzaSelection === true;
}

/** How many toppings the group allows; each topping counts once regardless of side. */
export function pizzaToppingLimit(mod: { maxSelector: number; noMaxSelection: boolean }): number {
  return mod.noMaxSelection || mod.maxSelector <= 0 ? Number.POSITIVE_INFINITY : mod.maxSelector;
}

/**
 * Tap a side button on one topping:
 * - on the topping's current side → the topping is removed;
 * - on another side → the topping moves there (does not count against the limit again);
 * - on an unselected topping → it is added on that side, unless the group is at its limit.
 */
export function tapPizzaSide(
  sides: PizzaSideMap,
  optionId: number,
  side: PizzaSide,
  limit: number,
): PizzaSideMap {
  const current = sides[optionId];
  if (current === side) {
    const next = { ...sides };
    delete next[optionId];
    return next;
  }
  if (current !== undefined) return { ...sides, [optionId]: side };
  if (Object.keys(sides).length >= limit) return sides;
  return { ...sides, [optionId]: side };
}

/** Selected option ids for a group, in the group's option order (feeds pricing and validation). */
export function pizzaSelectedIds(sides: PizzaSideMap, optionOrder: number[]): number[] {
  return optionOrder.filter((id) => sides[id] !== undefined);
}

/** Seed sides from already-selected options (defaults or a saved line): unknown sides start whole. */
export function seedPizzaSides(selectedIds: number[], saved?: PizzaSideMap): PizzaSideMap {
  const sides: PizzaSideMap = {};
  for (const id of selectedIds) sides[id] = saved?.[id] ?? 'whole';
  return sides;
}

/** Ticket / cart label for a topping, e.g. "Pepperoni (Left)". */
export function pizzaToppingLabel(name: string, side: PizzaSide | undefined): string {
  return side ? `${name} (${PIZZA_SIDE_LABELS[side]})` : name;
}
