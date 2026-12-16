import * as XLSX from 'xlsx';
import type {
  ExcelMenuData,
  Menu,
  Category,
  Item,
  Modifier,
  ModifierGroup,
  ModifierOption,
  ModifierModifierOption,
  Allergen,
  Tag,
  Setting,
  SalesCategory,
  CustomTax,
} from '@/types/menu';
import { serializeVisibility } from '@/lib/visibility';
import { snapToMenuColor, snapToCategoryColor } from '@/lib/posColors';
import { THREE_PO_PLATFORMS, THREE_PO_TYPE_EXCEL, parseThreePoPricing } from '@/lib/threePoPricing';
import { freshSalesCategories, resolveSaleCategory } from '@/lib/saleCategories';
import { buildModifierNesting, type ModifierNesting } from '@/lib/modifierNesting';

// Sheet names — must match the POS import schema exactly (order included).
const SHEET_NAMES = {
  MENU: 'Menu',
  CATEGORY: 'Category',
  SALES_CATEGORY: 'Sales Category',
  ITEM: 'Item',
  ITEM_MODIFIERS: 'Item Modifiers',
  CATEGORY_MODIFIER_GROUPS: 'Category ModifierGroups',
  CATEGORY_MODIFIERS: 'Category Modifiers',
  CATEGORY_ITEMS: 'Category Items',
  ITEM_MODIFIER_GROUP: 'Item Modifier Group',
  MODIFIER_GROUP: 'Modifier Group',
  MODIFIER: 'Modifier',
  MODIFIER_OPTION: 'Modifier Option',
  MODIFIER_MODIFIER_OPTIONS: 'Modifier ModifierOptions',
  ALLERGEN: 'Allergen',
  TAG: 'Tag',
  CUSTOM_TAXES: 'CustomTaxes',
  SETTING: 'Setting',
  ITEM_3PO: 'Item 3PO',
  MODIFIER_OPTION_3PO: 'Modifier Option 3PO',
};

// Column headers for each sheet — must match the POS import schema exactly
// (names AND order). Derived from real POS export files (business-1289 / 1585 / 596).
const HEADERS = {
  MENU: ['id', 'menuName', 'posDisplayName', 'posButtonColor', 'picture', 'sortOrder', 'settingId', 'visibility'],
  SALES_CATEGORY: ['id', 'name', 'isDefault'],
  CATEGORY: ['id', 'categoryName', 'posDisplayName', 'kdsDisplayName', 'color', 'image', 'kioskImage', 'parentCategoryId', 'tagIds', 'menuIds', 'sortOrder', 'settingId', 'visibility'],
  ITEM: [
    'id', 'itemName', 'posDisplayName', 'kdsName', 'itemDescription', 'itemPicture',
    'onlineImage', 'landscapeImage', 'thirdPartyImage', 'kioskItemImage', 'itemPrice',
    'taxLinkedWithParentSetting', 'calculatePricesWithTaxIncluded', 'takeoutException',
    'stockStatus', 'stockValue', 'orderQuantityLimit', 'minLimit', 'maxLimit', 'noMaxLimit',
    'stationIds', 'directToKdx', 'preparationTime', 'calories', 'tagIds', 'inheritTagsFromCategory',
    'saleCategory', 'saleCategoryId', 'allergenIds', 'inheritModifiersFromCategory', 'addonIds', 'isSpecialRequest',
    'customTaxId', 'settingId', 'isServeColdExempted', 'visibility',
  ],
  ITEM_MODIFIERS: ['itemId', 'modifierId', 'sortOrder'],
  CATEGORY_MODIFIER_GROUPS: ['categoryId', 'modifierGroupId', 'sortOrder'],
  CATEGORY_MODIFIERS: ['categoryId', 'modifierId', 'sortOrder'],
  CATEGORY_ITEMS: ['id', 'categoryId', 'itemId', 'sortOrder'],
  ITEM_MODIFIER_GROUP: ['itemId', 'modifierGroupId', 'sortOrder'],
  MODIFIER_GROUP: ['id', 'groupName', 'posDisplayName', 'visibility', 'modifierIds'],
  MODIFIER: [
    'id', 'modifierName', 'posDisplayName', 'isNested', 'addNested', 'modifierOptionPriceType',
    'isOptional', 'canGuestSelectMoreModifiers', 'multiSelect', 'limitIndividualModifierSelection',
    'minSelector', 'maxSelector', 'noMaxSelection', 'prefix', 'pizzaSelection', 'stockStatus',
    'price', 'visibility', 'parentModifierId', 'isSizeModifier', 'modType',
    'isWholeDynamicPricingEnabled', 'sortOrder',
  ],
  MODIFIER_OPTION: ['id', 'optionName', 'posDisplayName', 'price', 'isStockAvailable', 'isSizeModifier'],
  MODIFIER_MODIFIER_OPTIONS: ['modifierId', 'modifierOptionId', 'isDefaultSelected', 'maxLimit', 'optionDisplayName', 'sortOrder'],
  ALLERGEN: ['id', 'allergenName', 'iconId', 'isDefault'],
  TAG: ['id', 'tagName', 'iconId', 'isDefault'],
  CUSTOM_TAXES: ['id', 'name', 'rate'],
  SETTING: ['id', 'type', 'status'],
  ITEM_3PO: ['id', 'itemId', 'pickupPrice', 'deliveryPrice', 'inheritGeneralSettings', 'tpoType'],
  MODIFIER_OPTION_3PO: ['id', 'modifierOptionId', 'pickupPrice', 'deliveryPrice', 'inheritGeneralSettings', 'tpoType'],
};

// Convert data array to worksheet with headers (maps each row object by header key).
// Blank values (undefined/null/'') become ABSENT cells, not empty-string cells:
// aoa_to_sheet skips nulls. Real POS exports omit blank cells entirely, and the
// POS-side validator flags any cell that exists but is empty — so writing ''
// here makes otherwise-valid files fail import.
const createSheet = <T extends object>(data: readonly T[], headers: string[]): XLSX.WorkSheet => {
  const rows: unknown[][] = [headers];
  data.forEach((item) => {
    const record = item as Record<string, unknown>;
    rows.push(headers.map((header) => {
      const value = record[header];
      if (value === undefined || value === null) return null;
      if (typeof value === 'string' && value.trim() === '') return null;
      return value;
    }));
  });
  return XLSX.utils.aoa_to_sheet(rows);
};

// ---------------------------------------------------------------------------
// Setting sheet — synthesize one Active row per menu/category/item and assign
// each entity a settingId foreign key. Setting ids are their own id space.
// ---------------------------------------------------------------------------
interface SettingMaps {
  settings: Setting[];
  menuSid: Map<number, number>;
  catSid: Map<number, number>;
  itemSid: Map<number, number>;
}

const buildSettings = (data: ExcelMenuData): SettingMaps => {
  const settings: Setting[] = [];
  const menuSid = new Map<number, number>();
  const catSid = new Map<number, number>();
  const itemSid = new Map<number, number>();
  let next = 1;
  for (const it of data.items)      { settings.push({ id: next, type: 'Item',     status: 'Active' }); itemSid.set(it.id, next); next += 1; }
  for (const c of data.categories)  { settings.push({ id: next, type: 'Category', status: 'Active' }); catSid.set(c.id, next);  next += 1; }
  for (const m of data.menus)       { settings.push({ id: next, type: 'Menu',     status: 'Active' }); menuSid.set(m.id, next); next += 1; }
  return { settings, menuSid, catSid, itemSid };
};

// ---------------------------------------------------------------------------
// Per-sheet row builders for sheets that need computed/transformed values.
// (Sheets whose object keys already match the POS columns use createSheet directly.)
// ---------------------------------------------------------------------------

// The POS validator only allows group tokens / its own channels in `visibility`;
// `MenuBoard` is rejected (V1), so drop it and blank the cell if nothing remains.
const serializeExportVisibility = (entity: Parameters<typeof serializeVisibility>[0]): string => {
  const raw = serializeVisibility(entity);
  if (!raw) return '';
  try {
    const tokens = (JSON.parse(raw) as unknown[]).filter((t) => t !== 'MenuBoard');
    return tokens.length > 0 ? JSON.stringify(tokens) : '';
  } catch {
    return raw;
  }
};

const buildMenuRows = (menus: Menu[], sid: Map<number, number>) =>
  menus.map((m) => ({
    id: m.id, menuName: m.menuName, posDisplayName: m.posDisplayName,
    posButtonColor: snapToMenuColor(m.posButtonColor), picture: m.picture, sortOrder: m.sortOrder,
    settingId: sid.get(m.id) ?? '', visibility: serializeExportVisibility(m),
  }));

// The real POS importer resolves parentCategoryId in a single top-down pass,
// so every parent row must be emitted before its children. Order roots first,
// then descendants (depth-first), preserving original sibling order. A category
// whose parent isn't in the export is treated as a root; cyclic/leftover rows
// are appended last so nothing is dropped.
const sortCategoriesParentFirst = (cats: Category[]): Category[] => {
  const ids = new Set(cats.map((c) => c.id));
  const byParent = new Map<number | '', Category[]>();
  for (const c of cats) {
    const key = c.parentCategoryId && ids.has(c.parentCategoryId) ? c.parentCategoryId : '';
    const bucket = byParent.get(key);
    if (bucket) bucket.push(c);
    else byParent.set(key, [c]);
  }
  const out: Category[] = [];
  const visit = (parentKey: number | '') => {
    for (const c of byParent.get(parentKey) ?? []) {
      out.push(c);
      visit(c.id);
    }
  };
  visit('');
  if (out.length < cats.length) {
    const seen = new Set(out.map((c) => c.id));
    for (const c of cats) if (!seen.has(c.id)) out.push(c);
  }
  return out;
};

// Top-level categories must have a blank sortOrder (C6); subcategories need one
// (C7) — numbered 1..n within each parent in the given (parent-first) order.
// A parent that isn't exported makes the category a root.
const buildCategoryRows = (cats: Category[], sid: Map<number, number>) => {
  const ids = new Set(cats.map((c) => c.id));
  const nextInParent = new Map<number, number>();
  return cats.map((c) => {
    const parentId = c.parentCategoryId && ids.has(c.parentCategoryId) ? c.parentCategoryId : null;
    let sortOrder: number | '' = '';
    if (parentId !== null) {
      sortOrder = (nextInParent.get(parentId) ?? 0) + 1;
      nextInParent.set(parentId, sortOrder);
    }
    return { c, parentId, sortOrder };
  }).map(({ c, parentId, sortOrder }) => ({
    id: c.id, categoryName: c.categoryName, posDisplayName: c.posDisplayName,
    kdsDisplayName: c.kdsDisplayName, color: snapToCategoryColor(c.color), image: c.image, kioskImage: c.kioskImage,
    parentCategoryId: parentId ?? '', tagIds: c.tagIds, menuIds: c.menuIds,
    sortOrder, settingId: sid.get(c.id) ?? '', visibility: serializeExportVisibility(c),
  }));
};

const buildItemRows = (
  items: Item[],
  sid: Map<number, number>,
  salesCategories: readonly SalesCategory[],
) =>
  items.map((i) => {
    // saleCategory + saleCategoryId are both required by the POS importer and
    // must agree. Resolve one catalog row and write both from it.
    const sc = resolveSaleCategory(salesCategories, i.saleCategoryId, i.saleCategory);
    return {
      id: i.id, itemName: i.itemName, posDisplayName: i.posDisplayName, kdsName: i.kdsName,
      itemDescription: i.itemDescription, itemPicture: i.itemPicture, onlineImage: i.onlineImage,
      landscapeImage: i.landscapeImage, thirdPartyImage: i.thirdPartyImage, kioskItemImage: i.kioskItemImage,
      itemPrice: i.itemPrice, taxLinkedWithParentSetting: i.taxLinkedWithParentSetting,
      calculatePricesWithTaxIncluded: i.calculatePricesWithTaxIncluded, takeoutException: i.takeoutException,
      stockStatus: i.stockStatus, stockValue: i.stockValue, orderQuantityLimit: i.orderQuantityLimit,
      minLimit: i.minLimit, maxLimit: i.maxLimit || '', noMaxLimit: i.noMaxLimit, stationIds: i.stationIds, directToKdx: false,
      preparationTime: i.preparationTime, calories: i.calories, tagIds: i.tagIds,
      inheritTagsFromCategory: i.inheritTagsFromCategory,
      saleCategory: sc.name, saleCategoryId: sc.id,
      allergenIds: i.allergenIds, inheritModifiersFromCategory: i.inheritModifiersFromCategory,
      // Special Instructions is on unless the operator turned it off; a blank cell
      // would fail POS validation.
      addonIds: i.addonIds, isSpecialRequest: i.isSpecialRequest ?? true,
      // customTaxId: undefined when standard rate → absent cell (createSheet drops null/undefined).
      customTaxId: i.customTaxId ?? null,
      settingId: sid.get(i.id) ?? '', isServeColdExempted: false,
      visibility: serializeExportVisibility(i),
    };
  });

const buildModifierGroupRows = (groups: ModifierGroup[]) =>
  groups.map((g) => ({
    id: g.id, groupName: g.groupName, posDisplayName: g.posDisplayName,
    visibility: JSON.stringify([
      ...(g.onPrem !== false ? ['OnPrem'] : []),
      ...(g.offPrem !== false ? ['OffPrem'] : []),
    ]).replace(/^\[\]$/, ''),
    modifierIds: g.modifierIds,
  }));

//Move nested modifiers below their parent modifiers, since the excel imports items in order. This ensures each parent modifier is inserted before its children, preventing foreign key constraint errors.
const sortModifiersParentFirst = (mods: Modifier[], nesting: ModifierNesting): Modifier[] => {
  const hasParent = (modifier: Modifier) => nesting.nestedIds.has(modifier.id);

  return [...mods].sort((a, b) => Number(hasParent(a)) - Number(hasParent(b)));
};

const buildModifierRows = (mods: Modifier[], nesting: ModifierNesting, allMods: readonly Modifier[]) => {
  // 1-based position of each child among its parent's children, in the same
  // order buildModifierNesting resolved them (parent's modifierIds list, else
  // the modifiers pointing at it via parentModifierId).
  const position = new Map<number, number>();
  const ids = new Set(allMods.map((x) => x.id));
  for (const p of allMods) {
    const listed = String(p.modifierIds || '').split(',').map((s) => parseInt(s.trim(), 10))
      .filter((n) => !isNaN(n) && n > 0 && n !== p.id && ids.has(n));
    const children = listed.length > 0
      ? listed
      : allMods.filter((c) => c.id !== p.id && c.parentModifierId === p.id).map((c) => c.id);
    let pos = 0;
    for (const cid of children) {
      if (nesting.childToParent.get(cid) !== p.id) continue;
      pos += 1;
      if (!position.has(cid)) position.set(cid, pos);
    }
  }
  const childPosition = (id: number) => position.get(id) ?? 1;
  return mods.map((m) => {
    // A nested child modifier is one attached under an addNested parent.
    const isNestedChild = nesting.nestedIds.has(m.id);
    // modType is required by the POS importer; fall back when blank (e.g. nested
    // modifiers). isOptional is the boolean form derived from the resolved modType.
    const baseModType = m.modType || (m.isOptional === 'Required' || m.isOptional === 'Select one' ? 'Required' : 'Optional');
    // For nested children, Min is the source of truth for required/optional:
    // min >= 1 => Required (keep the min), min 0 => Optional (Push Optional preserved).
    // Top-level/flat modifiers keep the modType-driven behavior.
    const modType = isNestedChild
      ? (m.minSelector >= 1 ? 'Required' : (baseModType === 'Push Optional' ? 'Push Optional' : 'Optional'))
      : baseModType;
    const isOptional = modType !== 'Required';
    const isParent = m.addNested || nesting.parentIds.has(m.id);
    // Parent modifiers (M21-M23): optional => min 0; required => whole min in
    // [1, max]; max a whole number >= max(min, 1). When No Max Limit is on, max is
    // 1 and noMaxSelection carries the "unlimited" meaning. Non-parents export the
    // values modifierSelectionRules settled on; POS rule: minSelector must be 0
    // when a non-parent modifier is optional. Nested children keep their
    // configured min — it drives their required/optional status.
    // M24: a parent's max can't exceed its number of nested children.
    const childCount = [...nesting.childToParent.values()].filter((pid) => pid === m.id).length;
    const parentMax = m.noMaxSelection ? 1 : Math.max(1, Math.min(Math.floor(m.maxSelector) || 1, childCount));
    const parentMin = isOptional ? 0 : Math.min(Math.max(1, Math.floor(m.minSelector) || 1), parentMax);
    const minSelector = isParent
      ? parentMin
      : (isOptional && !isNestedChild ? 0 : m.minSelector);
    // POS rule: a modifier's max selection must be >= 1 — the POS silently drops one exported with max 0.
    const maxSelector = isParent ? parentMax : Math.max(1, m.maxSelector);
    // Individual limits only exist alongside Quantity (this app's canGuestSelectMoreModifiers).
    const limitIndividual = !m.addNested && m.canGuestSelectMoreModifiers && m.limitIndividualModifierSelection;
    return {
      id: m.id, modifierName: m.modifierName, posDisplayName: m.posDisplayName,
      isNested: isNestedChild, addNested: m.addNested,
      // POS rule: a nested container (addNested) carries no pricing of its own —
      // its price lives on the child modifiers' options — so it must export as
      // NoCharge regardless of the type stored on the parent.
      modifierOptionPriceType: m.addNested ? 'NoCharge' : m.modifierOptionPriceType,
      isOptional, // POS expects a boolean
      // The POS columns are the reverse of this app's fields: the POS
      // `canGuestSelectMoreModifiers` means "guest can pick more than one OPTION"
      // (this app's multiSelect), and the POS `multiSelect` means "guest can pick
      // the SAME option more than once" (this app's canGuestSelectMoreModifiers).
      // Real POS exports confirm it: a 29-max "Topping Options" carries
      // canGuestSelectMoreModifiers TRUE / multiSelect FALSE.
      // POS rule: neither flag may be TRUE when addNested is TRUE.
      canGuestSelectMoreModifiers: m.multiSelect && !m.addNested,
      multiSelect: m.canGuestSelectMoreModifiers && !m.addNested,
      limitIndividualModifierSelection: limitIndividual,
      minSelector, maxSelector,
      noMaxSelection: m.noMaxSelection,
      prefix: m.prefix, pizzaSelection: isNestedChild ? false : m.pizzaSelection, stockStatus: true,
      price: isParent ? 0 : m.price,
      // Nested children must have blank visibility (M1).
      visibility: isNestedChild ? '' : serializeExportVisibility(m),
      // Nested modifiers must reference their parent; top-level ones must not,
      // even when a stale parentModifierId is still stored on them.
      parentModifierId: nesting.childToParent.get(m.id) ?? '',
      isSizeModifier: m.isSizeModifier, modType,
      isWholeDynamicPricingEnabled: false,
      // Nested children need a 1-based position among their parent's children (M4).
      sortOrder: isNestedChild ? childPosition(m.id) : '',
    };
  });
};

// POS keeps option surcharge on the Modifier Option `price` column; the app
// stores it on the join's `maxLimit`. Map each option to its surcharge.
const buildOptionPriceMap = (joins: ModifierModifierOption[]): Map<number, number> => {
  const map = new Map<number, number>();
  for (const j of joins) {
    if (!map.has(j.modifierOptionId)) map.set(j.modifierOptionId, j.maxLimit ?? 0);
  }
  return map;
};

// POS importer requires optionName/posDisplayName ≥ 2 chars; pad legacy short names.
const padName = (s: string): string => {
  const t = (s || '').trim();
  return t.length < 2 ? `${t}.` : t;
};

const buildModifierOptionRows = (opts: ModifierOption[], priceMap: Map<number, number>) =>
  opts.map((o) => ({
    id: o.id, optionName: padName(o.optionName), posDisplayName: padName(o.posDisplayName),
    price: priceMap.get(o.id) ?? o.price ?? 0,
    isStockAvailable: o.isStockAvailable, isSizeModifier: o.isSizeModifier,
  }));

// The POS join `maxLimit` is the per-option quantity cap (the app's
// maxQtyPerOption). The surcharge lives on the option row (above). Only modifiers
// with Individual limits on carry a cap — every option needs one there (≥ 1).
// Everywhere else emit blank, matching real POS files: the POS reads blank as "no
// per-option cap", and writing 1 made downstream importers read every modifier as
// a Quantity modifier, which silently overrides Half & Half (pizzaSelection).
const buildModifierModifierOptionRows = (joins: ModifierModifierOption[], mods: Modifier[]) => {
  const individualIds = new Set(
    mods
      .filter((m) => !m.addNested && m.canGuestSelectMoreModifiers && m.limitIndividualModifierSelection)
      .map((m) => m.id),
  );
  return joins.map((j) => ({
    modifierId: j.modifierId, modifierOptionId: j.modifierOptionId,
    isDefaultSelected: j.isDefaultSelected,
    maxLimit: individualIds.has(j.modifierId) && j.maxQtyPerOption >= 1 ? j.maxQtyPerOption : '',
    optionDisplayName: j.optionDisplayName, sortOrder: j.sortOrder,
  }));
};

// POS icon catalog ids, keyed by lowercase tag/allergen name. Derived from real
// POS export files (identical across businesses): tag icons 1–12, allergen
// icons 13–24. Names not in the catalog fall back to the first icon of their
// kind — iconId must be a valid id, never blank.
const TAG_ICON_IDS: Record<string, number> = {
  vegan: 1, chicken: 2, beef: 3, seafood: 4, spicy: 5, glutenfree: 6,
  kosher: 7, halal: 8, beer: 9, wine: 10, cocktail: 11, 'non-alcoholic': 12,
  alcohol: 10, 'contains alcohol': 10,
};
const ALLERGEN_ICON_IDS: Record<string, number> = {
  milk: 13, eggs: 14, wheat: 15, soybean: 16, mustard: 17, sesame: 18,
  celery: 19, crustaceans: 20, fish: 21, 'mussels/oyster': 22, 'tree nuts': 23, peanuts: 24,
};

const buildAllergenRows = (allergens: Allergen[]) =>
  allergens.map((a) => ({
    id: a.id, allergenName: a.name,
    iconId: ALLERGEN_ICON_IDS[a.name.trim().toLowerCase()] ?? 13,
    isDefault: false,
  }));

const buildTagRows = (tags: Tag[]) =>
  tags.map((t) => ({
    id: t.id, tagName: t.name,
    iconId: TAG_ICON_IDS[t.name.trim().toLowerCase()] ?? 1,
    isDefault: t.isSystem === true,
  }));

// One row per platform per owner (an item or a modifier option), keyed by
// `idColumn`. Real POS exports key both 3PO sheets by the owner's own id — NOT
// its settingId — so `itemId` here is `Item.id`. When inherit=true,
// pickupPrice/deliveryPrice stay empty since the platform uses the general
// settings, not an override.
const build3PORows = (
  owners: readonly { id: number; threePoPricing?: string }[],
  idColumn: 'itemId' | 'modifierOptionId',
): Record<string, unknown>[] => {
  const rows: Record<string, unknown>[] = [];
  let id = 1;
  for (const owner of owners) {
    const pricing = parseThreePoPricing(owner.threePoPricing);
    for (const { key } of THREE_PO_PLATFORMS) {
      const p = pricing[key];
      rows.push({
        id: id++,
        [idColumn]: owner.id,
        pickupPrice: p.inherit ? undefined : p.pickupPrice,
        deliveryPrice: p.inherit ? undefined : p.deliveryPrice,
        inheritGeneralSettings: p.inherit,
        tpoType: THREE_PO_TYPE_EXCEL[key],
      });
    }
  }
  return rows;
};

// The POS importer requires sortOrder to be unique within its group (e.g. per
// itemId in Item Modifiers, per modifierId in Modifier ModifierOptions).
// Renumber 1..n within each group, preserving the existing relative order.
const renumberSortOrder = <T extends { sortOrder: number }>(rows: readonly T[], groupKey: (r: T) => number): T[] => {
  const counters = new Map<number, number>();
  return [...rows]
    .sort((a, b) => groupKey(a) - groupKey(b) || a.sortOrder - b.sortOrder)
    .map((r) => {
      const key = groupKey(r);
      const next = (counters.get(key) ?? 0) + 1;
      counters.set(key, next);
      return { ...r, sortOrder: next };
    });
};

// ---------------------------------------------------------------------------
// Workbook assembly (shared by exportToExcel and exportToBlob)
// ---------------------------------------------------------------------------
const buildWorkbook = (data: ExcelMenuData): XLSX.WorkBook => {
  const workbook = XLSX.utils.book_new();
  const { settings, menuSid, catSid, itemSid } = buildSettings(data);
  const optionPriceMap = buildOptionPriceMap(data.modifierModifierOptions);
  const nesting = buildModifierNesting(data.modifiers);
  const addNestedIds = new Set(data.modifiers.filter((m) => m.addNested).map((m) => m.id));

  const append = <T extends object>(rows: readonly T[], headers: string[], name: string) =>
    XLSX.utils.book_append_sheet(workbook, createSheet(rows, headers), name);

  // The POS only allows top-level modifiers to be linked to items/categories;
  // drop any join row pointing at a nested modifier.
  const itemModifiers = renumberSortOrder(
    data.itemModifiers.filter((im) => !nesting.nestedIds.has(im.modifierId)),
    (im) => im.itemId,
  );
  const categoryModifiers = renumberSortOrder(
    data.categoryModifiers.filter((cm) => !nesting.nestedIds.has(cm.modifierId)),
    (cm) => cm.categoryId,
  );

  // POS requires sortOrder unique across the WHOLE Menu/Category sheet (not per
  // menu/parent). Categories restart numbering per menu, so renumber sheet-wide
  // (constant group key) to dedupe while preserving relative order.
  append(renumberSortOrder(buildMenuRows(data.menus, menuSid), () => 0), HEADERS.MENU, SHEET_NAMES.MENU);
  // Categories must be parent-before-child for the POS importer's single-pass
  // parent resolution. Assign sortOrder directly from that order — do NOT run
  // renumberSortOrder here, since it re-sorts by the original sortOrder and would
  // undo the parent-first ordering.
  const orderedCategoryRows = buildCategoryRows(sortCategoriesParentFirst(data.categories), catSid)
    .map((row, i) => ({ ...row, sortOrder: i + 1 }));
  append(orderedCategoryRows, HEADERS.CATEGORY, SHEET_NAMES.CATEGORY);
  // Real POS exports place Sales Category between Category and Item. Fall back
  // to the POS defaults so an older workspace blob still exports a valid sheet.
  const salesCategories =
    data.salesCategories && data.salesCategories.length > 0
      ? data.salesCategories
      : freshSalesCategories();
  append(salesCategories, HEADERS.SALES_CATEGORY, SHEET_NAMES.SALES_CATEGORY);
  append(buildItemRows(data.items, itemSid, salesCategories), HEADERS.ITEM, SHEET_NAMES.ITEM);
  // Real POS exports place this sheet directly after Item.
  append(
    build3PORows(data.modifierOptions, 'modifierOptionId'),
    HEADERS.MODIFIER_OPTION_3PO, SHEET_NAMES.MODIFIER_OPTION_3PO,
  );
  append(itemModifiers, HEADERS.ITEM_MODIFIERS, SHEET_NAMES.ITEM_MODIFIERS);
  append(renumberSortOrder(data.categoryModifierGroups, (g) => g.categoryId), HEADERS.CATEGORY_MODIFIER_GROUPS, SHEET_NAMES.CATEGORY_MODIFIER_GROUPS);
  append(categoryModifiers, HEADERS.CATEGORY_MODIFIERS, SHEET_NAMES.CATEGORY_MODIFIERS);
  // The POS requires the join-row `id` to be unique within the Category Items
  // sheet. The store can reuse ids when an item is assigned to multiple
  // categories, so reassign sequential ids here (the id has no external
  // references — nothing points at categoryItems.id).
  const categoryItems = data.categoryItems.map((ci, i) => ({ ...ci, id: i + 1 }));
  append(categoryItems, HEADERS.CATEGORY_ITEMS, SHEET_NAMES.CATEGORY_ITEMS);
  append(data.itemModifierGroups, HEADERS.ITEM_MODIFIER_GROUP, SHEET_NAMES.ITEM_MODIFIER_GROUP);
  append(buildModifierGroupRows(data.modifierGroups), HEADERS.MODIFIER_GROUP, SHEET_NAMES.MODIFIER_GROUP);
  append(
    buildModifierRows(sortModifiersParentFirst(data.modifiers, nesting), nesting, data.modifiers),
    HEADERS.MODIFIER,
    SHEET_NAMES.MODIFIER,
  );
  append(buildModifierOptionRows(data.modifierOptions, optionPriceMap), HEADERS.MODIFIER_OPTION, SHEET_NAMES.MODIFIER_OPTION);
  append(
    renumberSortOrder(buildModifierModifierOptionRows(
      // M10: parent (nested-container) modifiers carry no option rows.
      data.modifierModifierOptions.filter((j) => !nesting.parentIds.has(j.modifierId) && !addNestedIds.has(j.modifierId)),
      data.modifiers,
    ), (r) => r.modifierId),
    HEADERS.MODIFIER_MODIFIER_OPTIONS, SHEET_NAMES.MODIFIER_MODIFIER_OPTIONS,
  );
  append(buildAllergenRows(data.allergens), HEADERS.ALLERGEN, SHEET_NAMES.ALLERGEN);
  append(buildTagRows(data.tags), HEADERS.TAG, SHEET_NAMES.TAG);
  // CustomTax object keys (id/name/rate) already match the columns.
  append((data.customTaxes ?? []) as CustomTax[], HEADERS.CUSTOM_TAXES, SHEET_NAMES.CUSTOM_TAXES);
  append(settings, HEADERS.SETTING, SHEET_NAMES.SETTING);
  append(build3PORows(data.items, 'itemId'), HEADERS.ITEM_3PO, SHEET_NAMES.ITEM_3PO);

  return workbook;
};

/**
 * Export menu data to an Excel file and trigger download.
 */
export const exportToExcel = (data: ExcelMenuData, filename: string = 'menu-data.xlsx'): void => {
  XLSX.writeFile(buildWorkbook(data), filename);
};

/**
 * Export menu data to a Blob (for custom download handling).
 */
export const exportToBlob = (data: ExcelMenuData): Blob => {
  const arrayBuffer = XLSX.write(buildWorkbook(data), { bookType: 'xlsx', type: 'array' });
  return new Blob([arrayBuffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
};
