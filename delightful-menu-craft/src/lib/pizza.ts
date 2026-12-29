/**
 * Pizza (half & half) topping selection, as the Android kiosk implements it.
 *
 * Source: android-kiosk (branch `internal`), module `kiosk/` — paths below are relative to
 * `kiosk/src/main/java/aio/app/kiosk/`.
 * - `adapters/modifier/ModifiersAdapter.kt:103-108` — only the item's own modifier group can be a
 *   pizza group (`parentModifierGroup.pizzaSelection`). Without nested modifiers each option is a
 *   topping row; with nested modifiers (`addNested`) each nested modifier is a row whose options
 *   are picked after a side.
 * - `:358-378`, `:658-708` — a topping row starts as one whole-pizza icon; tapping it reveals the
 *   Left / Whole / Right icons; tapping a side puts the topping on that side. Tapping any side of a
 *   topping that is already on the pizza does nothing (`selectedModifiers.contains → return`): the
 *   guest taps "Remove" (`:382`, `:603`) and picks again.
 * - `:678` — the group takes toppings up to maxSelector. Each topping counts once, whatever its
 *   side, so "1 to 2 sauces" can be a different sauce on each half. The source we have also locks
 *   the group at minSelector (`:355`, `:366`, `:380`); the live platforms don't, so neither do we.
 * - `viewmodels/CartViewModel.kt:290` — a default-selected topping starts on the whole pizza.
 * - Price: `utils/Constants.kt:366` (calculateModifierPrice) and `ui/main/ModifierViewActivity.kt:967`
 *   add each topping's option price whatever its side — there is no half price.
 * - Cart text: `utils/Extensions.kt:611-631` shows the side, as "(left)", only for options of a
 *   nested pizza group; options of a flat pizza group show no side.
 *
 * The POS preview does not use this module: the Android POS has no side picker.
 */

/** The kiosk's side values (`enums/PizzaSideEnum.kt`). */
export type PizzaSide = 'left' | 'full' | 'right';

/** Display order of the side icons (`res/layout/layout_pizza_selection.xml`). */
export const PIZZA_SIDES: readonly PizzaSide[] = ['left', 'full', 'right'];

export const PIZZA_SIDE_LABELS: Record<PizzaSide, string> = {
  left: 'Left half',
  full: 'Whole pizza',
  right: 'Right half',
};

/** optionId -> the side that topping is on, for one modifier (the group, or one nested modifier). */
export type PizzaSideMap = Record<number, PizzaSide>;

/** modifierId -> that modifier's topping sides. */
export type PizzaSelections = Record<number, PizzaSideMap>;

/** Only the item's own modifier group can be a pizza group. */
export function isPizzaGroup(mod: { pizzaSelection: boolean }, isRoot: boolean): boolean {
  return isRoot && mod.pizzaSelection === true;
}

/** How many toppings the group takes: maxSelector (no max / 0 = no cap). */
export function pizzaToppingLimit(mod: { maxSelector: number; noMaxSelection: boolean }): number {
  return mod.noMaxSelection || mod.maxSelector <= 0 ? Number.POSITIVE_INFINITY : mod.maxSelector;
}

/**
 * Tap a side icon on a flat pizza group's topping: an unselected topping goes on that side
 * unless the group is full; a topping already on the pizza is left as it is.
 */
export function pickPizzaSide(
  sides: PizzaSideMap,
  optionId: number,
  side: PizzaSide,
  limit: number,
): PizzaSideMap {
  if (sides[optionId] !== undefined) return sides;
  if (Object.keys(sides).length >= limit) return sides;
  return { ...sides, [optionId]: side };
}

/** "Remove" on a topping row. */
export function removePizzaTopping(sides: PizzaSideMap, optionId: number): PizzaSideMap {
  if (sides[optionId] === undefined) return sides;
  const next = { ...sides };
  delete next[optionId];
  return next;
}

/** Selected option ids for a group, in the group's option order (feeds pricing and validation). */
export function pizzaSelectedIds(sides: PizzaSideMap, optionOrder: number[]): number[] {
  return optionOrder.filter((id) => sides[id] !== undefined);
}

/** Seed sides from already-selected options (defaults or a saved line): unknown sides start on the whole pizza. */
export function seedPizzaSides(selectedIds: number[], saved?: PizzaSideMap): PizzaSideMap {
  const sides: PizzaSideMap = {};
  for (const id of selectedIds) sides[id] = saved?.[id] ?? 'full';
  return sides;
}

/** Cart text for a nested pizza group's option, e.g. "Pepperoni (left)". */
export function pizzaToppingLabel(name: string, side: PizzaSide | undefined): string {
  return side ? `${name} (${side})` : name;
}
