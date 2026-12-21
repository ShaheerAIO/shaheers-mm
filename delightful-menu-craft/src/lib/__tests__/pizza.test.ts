import { describe, expect, it } from 'vitest';
import {
  isPizzaGroup,
  pizzaSelectedIds,
  pizzaToppingLabel,
  pizzaToppingLimit,
  seedPizzaSides,
  tapPizzaSide,
} from '@/lib/pizza';
import { effectiveUnitPrice } from '@/lib/posPricing';

describe('isPizzaGroup', () => {
  it('only treats a top-level modifier with pizzaSelection as a pizza group', () => {
    expect(isPizzaGroup({ pizzaSelection: true }, true)).toBe(true);
    expect(isPizzaGroup({ pizzaSelection: true }, false)).toBe(false);
    expect(isPizzaGroup({ pizzaSelection: false }, true)).toBe(false);
  });
});

describe('pizzaToppingLimit', () => {
  it('uses maxSelector, with no max or 0 meaning unlimited', () => {
    expect(pizzaToppingLimit({ maxSelector: 3, noMaxSelection: false })).toBe(3);
    expect(pizzaToppingLimit({ maxSelector: 3, noMaxSelection: true })).toBe(Infinity);
    expect(pizzaToppingLimit({ maxSelector: 0, noMaxSelection: false })).toBe(Infinity);
  });
});

describe('tapPizzaSide', () => {
  it('adds an unselected topping on the tapped side', () => {
    expect(tapPizzaSide({}, 1, 'left', 2)).toEqual({ 1: 'left' });
  });

  it('removes a topping when its current side is tapped again', () => {
    expect(tapPizzaSide({ 1: 'left' }, 1, 'left', 2)).toEqual({});
  });

  it('moves a topping to another side without counting it twice', () => {
    expect(tapPizzaSide({ 1: 'left', 2: 'whole' }, 1, 'right', 2)).toEqual({ 1: 'right', 2: 'whole' });
  });

  it('counts each topping once toward the limit, whatever its side', () => {
    const atMax = { 1: 'left', 2: 'right' } as const;
    expect(tapPizzaSide(atMax, 3, 'whole', 2)).toBe(atMax);
    expect(tapPizzaSide(atMax, 3, 'whole', 3)).toEqual({ 1: 'left', 2: 'right', 3: 'whole' });
  });
});

describe('seedPizzaSides / pizzaSelectedIds', () => {
  it('starts defaults on the whole pizza and keeps saved sides', () => {
    expect(seedPizzaSides([1, 2], { 2: 'left' })).toEqual({ 1: 'whole', 2: 'left' });
  });

  it('lists selected ids in option order', () => {
    expect(pizzaSelectedIds({ 3: 'left', 1: 'whole' }, [1, 2, 3])).toEqual([1, 3]);
  });
});

describe('pizza pricing', () => {
  it('charges a topping its option price on a half or the whole', () => {
    const joins = [
      { modifierId: 10, modifierOptionId: 1, isDefaultSelected: false, maxLimit: 1.5, optionDisplayName: '', sortOrder: 0, maxQtyPerOption: 1 },
      { modifierId: 10, modifierOptionId: 2, isDefaultSelected: false, maxLimit: 2, optionDisplayName: '', sortOrder: 1, maxQtyPerOption: 1 },
    ];
    const mods = [{ id: 10, isSizeModifier: false }];
    const half = pizzaSelectedIds({ 1: 'left', 2: 'right' }, [1, 2]);
    const whole = pizzaSelectedIds({ 1: 'whole', 2: 'whole' }, [1, 2]);
    expect(effectiveUnitPrice(10, { 10: half }, mods, joins)).toBe(13.5);
    expect(effectiveUnitPrice(10, { 10: whole }, mods, joins)).toBe(13.5);
  });
});

describe('pizzaToppingLabel', () => {
  it('appends the side', () => {
    expect(pizzaToppingLabel('Pepperoni', 'left')).toBe('Pepperoni (Left)');
    expect(pizzaToppingLabel('Pepperoni', undefined)).toBe('Pepperoni');
  });
});
