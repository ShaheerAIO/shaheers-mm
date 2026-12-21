import { describe, expect, it } from 'vitest';
import {
  categoryTarget,
  describeTarget,
  itemContext,
  itemsTarget,
  modifierContext,
  modifierTarget,
  nameList,
  optionContext,
  optionTarget,
  targetSummary,
  targetTitle,
  type MenuLookup,
} from '@/lib/feedbackTargets';
import { sniffImageType } from '@/lib/feedbackImages';
import type { Category, Item, Menu, Modifier, ModifierOption } from '@/types/menu';

const menu = (id: number, menuName: string, posDisplayName = '') => ({ id, menuName, posDisplayName }) as Menu;
const cat = (id: number, categoryName: string, menuIds: string, parentCategoryId: number | null = null) =>
  ({ id, categoryName, posDisplayName: '', menuIds, parentCategoryId }) as Category;
const item = (id: number, itemName: string, posDisplayName = '') => ({ id, itemName, posDisplayName }) as Item;
const mod = (id: number, modifierName: string) => ({ id, modifierName, posDisplayName: '' }) as Modifier;
const opt = (id: number, optionName: string, parentModifierId: number) =>
  ({ id, optionName, posDisplayName: '', parentModifierId }) as ModifierOption;

const data: MenuLookup = {
  menus: [menu(1, 'Lunch'), menu(2, 'Dinner', 'Evening')],
  categories: [cat(10, 'Food', '1'), cat(11, 'Burgers', '1, 2', 10), cat(12, 'Sides', '')],
  items: [item(100, 'Cheeseburger', 'Cheese burger'), item(101, 'Fries'), item(102, 'Lonely')],
  categoryItems: [
    { id: 1, categoryId: 11, itemId: 100, sortOrder: 0 },
    { id: 2, categoryId: 12, itemId: 101, sortOrder: 0 },
  ],
  itemModifiers: [
    { itemId: 100, modifierId: 200, sortOrder: 0 },
    { itemId: 101, modifierId: 200, sortOrder: 0 },
  ],
  categoryModifiers: [{ categoryId: 12, modifierId: 200, sortOrder: 0 }],
  modifiers: [mod(200, 'Sauce'), mod(201, 'Unused')],
  modifierOptions: [opt(300, 'Ketchup', 200), opt(301, 'Orphan', 999)],
  modifierModifierOptions: [
    { modifierId: 200, modifierOptionId: 300, isDefaultSelected: false, maxLimit: 0, optionDisplayName: '', sortOrder: 0, maxQtyPerOption: 1 },
    { modifierId: 201, modifierOptionId: 300, isDefaultSelected: false, maxLimit: 0, optionDisplayName: '', sortOrder: 1, maxQtyPerOption: 1 },
  ],
};

describe('feedback target context', () => {
  it('an item shows its category and menus (display names preferred)', () => {
    expect(itemContext(data, 100)).toBe('Category: Burgers\nMenus: Lunch, Evening');
    expect(itemContext(data, 101)).toBe('Category: Sides');
    expect(itemContext(data, 102)).toBeNull();
  });

  it('a category shows its parent and menus', () => {
    expect(categoryTarget(data, data.categories[1])).toEqual({
      kind: 'category',
      ids: [11],
      labels: ['Burgers'],
      context: 'Inside: Food\nMenus: Lunch, Evening',
    });
    expect(describeTarget(data, 'category', [12])).toBeNull();
  });

  it('a modifier shows the items and categories using it', () => {
    expect(modifierContext(data, 200)).toBe('Used by 2 items: Cheese burger, Fries\nSet on 1 category: Sides');
    expect(modifierContext(data, 201)).toBe('Not used by any item');
    expect(modifierContext(data, 999)).toBeNull();
    expect(modifierTarget(data, data.modifiers[0]).labels).toEqual(['Sauce']);
  });

  it('an option shows its modifier: the one it was opened under, else every modifier listing it', () => {
    expect(optionTarget(data, data.modifierOptions[0], data.modifiers[0]).context).toBe(
      'Modifier: Sauce\nUsed by 2 items: Cheese burger, Fries\nSet on 1 category: Sides',
    );
    expect(optionContext(data, 300)).toBe(
      'Modifiers: Sauce, Unused\nUsed by 2 items: Cheese burger, Fries\nSet on 1 category: Sides',
    );
    expect(optionContext(data, 301)).toBeNull();
  });

  it('several items: one line each', () => {
    const t = itemsTarget(data, [data.items[0], data.items[1], data.items[2]]);
    expect(t.ids).toEqual([100, 101, 102]);
    expect(t.labels).toEqual(['Cheese burger', 'Fries', 'Lonely']);
    expect(t.context).toBe('Cheese burger: Burgers (Lunch, Evening)\nFries: Sides\nLonely: no category');
  });

  it('ids missing from the workspace describe nothing, so callers fall back to the stored context', () => {
    expect(describeTarget(data, 'item', [5])).toBeNull();
    expect(describeTarget(data, 'item', [5, 6])).toBeNull();
    expect(describeTarget(data, 'option', [5])).toBeNull();
    expect(describeTarget(data, 'general', [])).toBeNull();
  });

  it('long contexts are capped at what the server keeps', () => {
    const many: MenuLookup = {
      ...data,
      items: Array.from({ length: 100 }, (_, i) => item(i + 1, 'x'.repeat(40))),
      categoryItems: Array.from({ length: 100 }, (_, i) => ({ id: i, categoryId: 11, itemId: i + 1, sortOrder: 0 })),
    };
    const ctx = describeTarget(many, 'item', many.items.map((i) => i.id))!;
    expect(ctx.length).toBeLessThanOrEqual(1000);
    expect(ctx.split('\n').at(-1)).toBe('and 92 more');
  });
});

describe('feedback target labels', () => {
  it('summaries', () => {
    expect(targetSummary('general', [])).toBe('General');
    expect(targetSummary('item', ['Fries'])).toBe('Fries');
    expect(targetSummary('category', [])).toBe('Category');
    expect(targetSummary('item', ['A', 'B', 'C'])).toBe('3 items: A, B, C');
    expect(targetSummary('item', ['A', 'B', 'C', 'D', 'E', 'F'])).toBe('6 items: A, B, C, D, E and 1 more');
    expect(targetTitle('option', ['Ketchup'])).toBe('Option: Ketchup');
    expect(targetTitle('category', ['A', 'B'])).toBe('2 categories: A, B');
    expect(targetTitle('general', [])).toBe('General');
  });

  it('nameList drops duplicates', () => {
    expect(nameList(['a', 'b', 'a'])).toBe('a, b');
    expect(nameList(['a', 'b', 'c'], 2)).toBe('a, b and 1 more');
  });
});

describe('sniffImageType', () => {
  const bytes = (...b: number[]) => new Uint8Array(b);
  it('trusts the bytes', () => {
    expect(sniffImageType(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('image/jpeg');
    expect(sniffImageType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe('image/png');
    expect(sniffImageType(new TextEncoder().encode('RIFF\x01\x00\x00\x00WEBPVP8 '))).toBe('image/webp');
    expect(sniffImageType(new TextEncoder().encode('RIFF\x01\x00\x00\x00WAVEfmt '))).toBeNull();
    expect(sniffImageType(new TextEncoder().encode('GIF89a'))).toBeNull();
    expect(sniffImageType(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg">'))).toBeNull();
    expect(sniffImageType(bytes(0x89, 0x50))).toBeNull();
  });
});
