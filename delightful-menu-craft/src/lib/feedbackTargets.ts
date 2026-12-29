import type { FeedbackTargetKind } from '@/lib/backend/types';
import type {
  Category,
  CategoryItem,
  CategoryModifier,
  Item,
  ItemModifier,
  Menu,
  Modifier,
  ModifierModifierOption,
  ModifierOption,
} from '@/types/menu';

// What a client-feedback note is about, and where that thing sits in the menu
// ("Category: Burgers / Menu: Lunch", "Used by 3 items: …"). The share page
// captures this at submit time; the staff Feedback tab recomputes it from the
// open workspace on hover and falls back to the captured text.

export interface FeedbackTarget {
  kind: FeedbackTargetKind;
  ids: number[];
  labels: string[];
  context: string | null;
}

/** The parts of the menu store these helpers read. */
export interface MenuLookup {
  menus: Menu[];
  categories: Category[];
  items: Item[];
  categoryItems: CategoryItem[];
  itemModifiers: ItemModifier[];
  categoryModifiers: CategoryModifier[];
  modifiers: Modifier[];
  modifierOptions: ModifierOption[];
  modifierModifierOptions: ModifierModifierOption[];
}

/** The server keeps at most this much context per note. */
const MAX_CONTEXT = 1000;
const MAX_NAMES = 8;

const display = (pos: string | undefined, name: string) => pos?.trim() || name;
export const itemLabel = (i: Item) => display(i.posDisplayName, i.itemName);
export const categoryLabel = (c: Category) => display(c.posDisplayName, c.categoryName);
export const modifierLabel = (m: Modifier) => display(m.posDisplayName, m.modifierName);
export const optionLabel = (o: ModifierOption) => display(o.posDisplayName, o.optionName);
const menuLabel = (m: Menu) => display(m.posDisplayName, m.menuName);

export const targetKey = (kind: FeedbackTargetKind, id: number) => `${kind}:${id}`;

const KIND_NOUN: Record<FeedbackTargetKind, [string, string]> = {
  item: ['item', 'items'],
  category: ['category', 'categories'],
  modifier: ['modifier', 'modifiers'],
  option: ['option', 'options'],
  general: ['note', 'notes'],
};

export const KIND_LABEL: Record<FeedbackTargetKind, string> = {
  item: 'Item',
  category: 'Category',
  modifier: 'Modifier',
  option: 'Option',
  general: 'General',
};

/** "A, B, C", or "A, B, … and 4 more" past `max`. Duplicates dropped. */
export function nameList(names: string[], max = MAX_NAMES): string {
  const unique = [...new Set(names)];
  if (unique.length <= max) return unique.join(', ');
  return `${unique.slice(0, max).join(', ')} and ${unique.length - max} more`;
}

/** One-line description of a note's target: "Burger", "3 items: A, B, C", "General". */
export function targetSummary(kind: FeedbackTargetKind, labels: string[]): string {
  if (kind === 'general') return 'General';
  if (labels.length <= 1) return labels[0] || KIND_LABEL[kind];
  return `${labels.length} ${KIND_NOUN[kind][1]}: ${nameList(labels, 5)}`;
}

/** Like targetSummary, but names the kind of a single target: "Category: Burgers". */
export function targetTitle(kind: FeedbackTargetKind, labels: string[]): string {
  if (kind === 'general' || labels.length > 1 || !labels[0]) return targetSummary(kind, labels);
  return `${KIND_LABEL[kind]}: ${labels[0]}`;
}

const count = (n: number, kind: FeedbackTargetKind) => `${n} ${KIND_NOUN[kind][n === 1 ? 0 : 1]}`;

export const csvIds = (csv: string | undefined) =>
  (csv ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map(Number)
    .filter(Number.isFinite);

function menusOf(data: MenuLookup, categories: Category[]): string[] {
  const ids = new Set(categories.flatMap((c) => csvIds(c.menuIds)));
  return data.menus.filter((m) => ids.has(m.id)).map(menuLabel);
}

function categoriesOfItem(data: MenuLookup, itemId: number): Category[] {
  const ids = new Set(data.categoryItems.filter((ci) => ci.itemId === itemId).map((ci) => ci.categoryId));
  return data.categories.filter((c) => ids.has(c.id));
}

function itemsUsingModifiers(data: MenuLookup, modifierIds: Set<number>): Item[] {
  const ids = new Set(data.itemModifiers.filter((im) => modifierIds.has(im.modifierId)).map((im) => im.itemId));
  return data.items.filter((i) => ids.has(i.id));
}

function categoriesUsingModifiers(data: MenuLookup, modifierIds: Set<number>): Category[] {
  const ids = new Set(data.categoryModifiers.filter((cm) => modifierIds.has(cm.modifierId)).map((cm) => cm.categoryId));
  return data.categories.filter((c) => ids.has(c.id));
}

function usage(data: MenuLookup, modifierIds: Set<number>): string[] {
  const items = itemsUsingModifiers(data, modifierIds);
  const categories = categoriesUsingModifiers(data, modifierIds);
  const lines: string[] = [];
  if (items.length) lines.push(`Used by ${count(items.length, 'item')}: ${nameList(items.map(itemLabel))}`);
  if (categories.length) {
    lines.push(`Set on ${count(categories.length, 'category')}: ${nameList(categories.map(categoryLabel))}`);
  }
  return lines;
}

/** "Category: Burgers\nMenu: Lunch" for one item; null if it isn't in any category. */
export function itemContext(data: MenuLookup, itemId: number): string | null {
  const categories = categoriesOfItem(data, itemId);
  if (!categories.length) return null;
  const lines = [`${categories.length === 1 ? 'Category' : 'Categories'}: ${nameList(categories.map(categoryLabel))}`];
  const menus = menusOf(data, categories);
  if (menus.length) lines.push(`${menus.length === 1 ? 'Menu' : 'Menus'}: ${nameList(menus)}`);
  return lines.join('\n');
}

/** Parent category and menus of one category. */
export function categoryContext(data: MenuLookup, categoryId: number): string | null {
  const category = data.categories.find((c) => c.id === categoryId);
  if (!category) return null;
  const lines: string[] = [];
  const parent = data.categories.find((c) => c.id === category.parentCategoryId);
  if (parent) lines.push(`Inside: ${categoryLabel(parent)}`);
  const menus = menusOf(data, [category]);
  if (menus.length) lines.push(`${menus.length === 1 ? 'Menu' : 'Menus'}: ${nameList(menus)}`);
  return lines.join('\n') || null;
}

/** Items (and categories) a modifier is attached to. */
export function modifierContext(data: MenuLookup, modifierId: number): string | null {
  if (!data.modifiers.some((m) => m.id === modifierId)) return null;
  return usage(data, new Set([modifierId])).join('\n') || 'Not used by any item';
}

/**
 * The modifier an option belongs to and the items using it. Without
 * `modifierId`, every modifier that lists the option counts.
 */
export function optionContext(data: MenuLookup, optionId: number, modifierId?: number): string | null {
  const option = data.modifierOptions.find((o) => o.id === optionId);
  if (!option) return null;
  const modifierIds = new Set(
    modifierId != null
      ? [modifierId]
      : [
          ...data.modifierModifierOptions.filter((j) => j.modifierOptionId === optionId).map((j) => j.modifierId),
          option.parentModifierId,
        ],
  );
  const modifiers = data.modifiers.filter((m) => modifierIds.has(m.id));
  if (!modifiers.length) return null;
  const lines = [`${modifiers.length === 1 ? 'Modifier' : 'Modifiers'}: ${nameList(modifiers.map(modifierLabel))}`];
  return [...lines, ...usage(data, new Set(modifiers.map((m) => m.id)))].join('\n');
}

/** One line per item for bulk notes: "Burger: Burgers (Lunch)". */
function bulkItemContext(data: MenuLookup, ids: number[]): string | null {
  const lines = ids.flatMap((id) => {
    const item = data.items.find((i) => i.id === id);
    if (!item) return [];
    const categories = categoriesOfItem(data, id);
    if (!categories.length) return [`${itemLabel(item)}: no category`];
    const menus = menusOf(data, categories);
    const where = nameList(categories.map(categoryLabel), 3);
    return [`${itemLabel(item)}: ${where}${menus.length ? ` (${nameList(menus, 3)})` : ''}`];
  });
  if (!lines.length) return null;
  return lines.length <= MAX_NAMES
    ? lines.join('\n')
    : [...lines.slice(0, MAX_NAMES), `and ${lines.length - MAX_NAMES} more`].join('\n');
}

/**
 * Where a note's target sits in `data`, or null when none of its ids exist
 * there (e.g. the workspace changed since the note was left).
 */
export function describeTarget(data: MenuLookup, kind: FeedbackTargetKind, ids: number[]): string | null {
  if (!ids.length) return null;
  let text: string | null = null;
  switch (kind) {
    case 'item':
      text = ids.length === 1 ? itemContext(data, ids[0]) : bulkItemContext(data, ids);
      break;
    case 'category':
      text = ids.map((id) => categoryContext(data, id)).filter(Boolean).join('\n') || null;
      break;
    case 'modifier':
      text = ids.map((id) => modifierContext(data, id)).filter(Boolean).join('\n') || null;
      break;
    case 'option':
      text = ids.map((id) => optionContext(data, id)).filter(Boolean).join('\n') || null;
      break;
    default:
      text = null;
  }
  return text ? text.slice(0, MAX_CONTEXT) : null;
}

export function itemsTarget(data: MenuLookup, items: Item[]): FeedbackTarget {
  const ids = items.map((i) => i.id);
  return { kind: 'item', ids, labels: items.map(itemLabel), context: describeTarget(data, 'item', ids) };
}

export function categoryTarget(data: MenuLookup, category: Category): FeedbackTarget {
  return {
    kind: 'category',
    ids: [category.id],
    labels: [categoryLabel(category)],
    context: categoryContext(data, category.id),
  };
}

export function modifierTarget(data: MenuLookup, modifier: Modifier): FeedbackTarget {
  return {
    kind: 'modifier',
    ids: [modifier.id],
    labels: [modifierLabel(modifier)],
    context: modifierContext(data, modifier.id),
  };
}

export function optionTarget(data: MenuLookup, option: ModifierOption, modifier?: Modifier): FeedbackTarget {
  const context = optionContext(data, option.id, modifier?.id);
  return { kind: 'option', ids: [option.id], labels: [optionLabel(option)], context: context?.slice(0, MAX_CONTEXT) ?? null };
}
