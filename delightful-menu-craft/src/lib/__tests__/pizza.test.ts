import { describe, expect, it } from 'vitest';
import {
  isPizzaGroup,
  pickPizzaSide,
  pizzaSelectedIds,
  pizzaToppingLabel,
  pizzaToppingLimit,
  removePizzaTopping,
  seedPizzaSides,
} from '@/lib/pizza';
import { modifierSurchargePerUnit } from '@/lib/posPricing';

describe('isPizzaGroup', () => {
  it('only treats the item’s own modifier with pizzaSelection as a pizza group', () => {
    expect(isPizzaGroup({ pizzaSelection: true }, true)).toBe(true);
    expect(isPizzaGroup({ pizzaSelection: true }, false)).toBe(false);
    expect(isPizzaGroup({ pizzaSelection: false }, true)).toBe(false);
  });
});

describe('pizzaToppingLimit', () => {
  it('takes toppings up to maxSelector, whatever the minimum', () => {
    expect(pizzaToppingLimit({ maxSelector: 2, noMaxSelection: false })).toBe(2);
    expect(pizzaToppingLimit({ maxSelector: 1, noMaxSelection: false })).toBe(1);
  });

  it('has no cap without a maximum', () => {
    expect(pizzaToppingLimit({ maxSelector: 3, noMaxSelection: true })).toBe(Infinity);
    expect(pizzaToppingLimit({ maxSelector: 0, noMaxSelection: false })).toBe(Infinity);
  });

  it('lets a "1 to 2" sauce group put a different sauce on each half', () => {
    const limit = pizzaToppingLimit({ maxSelector: 2, noMaxSelection: false });
    const half = pickPizzaSide({}, 1, 'left', limit);
    expect(pickPizzaSide(half, 2, 'right', limit)).toEqual({ 1: 'left', 2: 'right' });
  });
});

describe('pickPizzaSide', () => {
  it('puts an unselected topping on the tapped side', () => {
    expect(pickPizzaSide({}, 1, 'left', 2)).toEqual({ 1: 'left' });
  });

  it('ignores any side tap on a topping already on the pizza (Remove first)', () => {
    const sides = { 1: 'left' } as const;
    expect(pickPizzaSide(sides, 1, 'left', 2)).toBe(sides);
    expect(pickPizzaSide(sides, 1, 'right', 2)).toBe(sides);
  });

  it('counts each topping once toward the limit, whatever its side', () => {
    const full = { 1: 'left', 2: 'right' } as const;
    expect(pickPizzaSide(full, 3, 'full', 2)).toBe(full);
    expect(pickPizzaSide(full, 3, 'full', 3)).toEqual({ 1: 'left', 2: 'right', 3: 'full' });
  });
});

describe('removePizzaTopping', () => {
  it('takes the topping off and frees its slot', () => {
    const next = removePizzaTopping({ 1: 'left', 2: 'right' }, 1);
    expect(next).toEqual({ 2: 'right' });
    expect(pickPizzaSide(next, 3, 'full', 2)).toEqual({ 2: 'right', 3: 'full' });
  });
});

describe('seedPizzaSides / pizzaSelectedIds', () => {
  it('starts defaults on the whole pizza and keeps saved sides', () => {
    expect(seedPizzaSides([1, 2], { 2: 'left' })).toEqual({ 1: 'full', 2: 'left' });
  });

  it('lists selected ids in option order', () => {
    expect(pizzaSelectedIds({ 3: 'left', 1: 'full' }, [1, 2, 3])).toEqual([1, 3]);
  });
});

describe('pizza pricing', () => {
  it('charges a topping its option price on a half or the whole', () => {
    const joins = [
      { modifierId: 10, modifierOptionId: 1, isDefaultSelected: false, maxLimit: 1.5, optionDisplayName: '', sortOrder: 0, maxQtyPerOption: 1 },
      { modifierId: 10, modifierOptionId: 2, isDefaultSelected: false, maxLimit: 2, optionDisplayName: '', sortOrder: 1, maxQtyPerOption: 1 },
    ];
    const half = pizzaSelectedIds({ 1: 'left', 2: 'right' }, [1, 2]);
    const whole = pizzaSelectedIds({ 1: 'full', 2: 'full' }, [1, 2]);
    expect(modifierSurchargePerUnit({ 10: half }, joins)).toBe(3.5);
    expect(modifierSurchargePerUnit({ 10: whole }, joins)).toBe(3.5);
  });
});

describe('pizzaToppingLabel', () => {
  it('appends the kiosk side value', () => {
    expect(pizzaToppingLabel('Pepperoni', 'left')).toBe('Pepperoni (left)');
    expect(pizzaToppingLabel('Pepperoni', undefined)).toBe('Pepperoni');
  });
});
