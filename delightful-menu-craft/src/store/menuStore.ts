import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import type {
  Menu,
  Category,
  Item,
  Modifier,
  ModifierOption,
  ModifierGroup,
  ModifierModifierOption,
  ItemModifier,
  CategoryModifierGroup,
  CategoryModifier,
  CategoryItem,
  ItemModifierGroup,
  Allergen,
  Tag,
  Station,
  SalesCategory,
  CustomTax,
  ExcelMenuData,
  TabType,
  ViewMode,
  AiPatch,
  ModifierPreset,
  ItemModifierConfig,
  OptionOverride,
  OptionOverridePatch,
} from '@/types/menu';
import { DEFAULT_MENU_COLOR, snapToMenuColor, snapToCategoryColor } from '@/lib/posColors';
import {
  DEFAULT_SALE_CATEGORY,
  DEFAULT_SALE_CATEGORY_ID,
  freshSalesCategories,
  nextSaleCategoryId,
  resolveSaleCategory,
} from '@/lib/saleCategories';
import { resolveOptionPriceScope } from '@/lib/optionPriceScope';
import { buildModifierNesting } from '@/lib/modifierNesting';
import { normalizeModifierSelections, type ModifierSelectionFix } from '@/lib/modifierSelectionRules';
import {
  applyOverridePatch,
  getItemModifierConfig,
  getModifierDescendantIds,
  mergeOverrides,
  normalizeConfigs,
  normalizeOverrides,
  stripOptionFromOverrides,
  upsertItemModifierConfig,
} from '@/lib/optionOverrides';

// System tags are always present in the store and cannot be deleted.
export const SYSTEM_TAGS: Tag[] = [
  { id: 1, name: 'Contains Alcohol', icon: 'Wine', color: '#ef4444', isSystem: true },
];

const parseStationIdsCsv = (csv: string | undefined): number[] => {
  if (!csv?.trim()) return [];
  return csv
    .split(',')
    .map((p) => parseInt(p.trim(), 10))
    .filter((n) => !isNaN(n) && n > 0);
};

const serializeStationIdsCsv = (ids: number[]): string =>
  Array.from(new Set(ids))
    .sort((a, b) => a - b)
    .join(',');

const getNextStationId = (stations: Station[]): number =>
  stations.length === 0 ? 1 : Math.max(...stations.map((s) => s.id)) + 1;

/** Remove an id from comma-separated modifier id lists (nested / group refs). */
function stripModifierIdFromCommaList(list: string | undefined, removeId: number): string {
  if (!list?.trim()) return '';
  return list
    .split(',')
    .map((x) => parseInt(x.trim(), 10))
    .filter((n) => !isNaN(n) && n > 0 && n !== removeId)
    .join(',');
}

interface MenuState {
  // UI State
  activeTab: TabType;
  viewMode: ViewMode;
  selectedMenuId: number | null;
  selectedCategoryId: number | null;
  selectedItemId: number | null;
  selectedModifierId: number | null;
  editingCategoryId: number | null;
  editingMenuId: number | null;
  isDataLoaded: boolean;
  /** True when this tab is viewing a project it doesn't hold the edit lock for. */
  isReadOnly: boolean;
  isCreatingModifier: boolean;
  isCreatingOption: boolean;
  pendingOption: {
    optionName: string;
    posDisplayName: string;
    isStockAvailable: boolean;
    isSizeModifier: boolean;
  } | null;
  
  // Data (matches Excel sheets)
  // Excel sheets
  menus: Menu[];
  categories: Category[];
  items: Item[];
  itemModifiers: ItemModifier[];
  categoryModifierGroups: CategoryModifierGroup[];
  categoryModifiers: CategoryModifier[];
  categoryItems: CategoryItem[];
  itemModifierGroups: ItemModifierGroup[];
  modifierGroups: ModifierGroup[];
  modifiers: Modifier[];
  modifierOptions: ModifierOption[];
  modifierModifierOptions: ModifierModifierOption[];
  allergens: Allergen[];
  tags: Tag[];
  salesCategories: SalesCategory[];
  customTaxes: CustomTax[];

  // Derived / helper data (not part of Excel schema)
  stations: Station[]; // canonical station catalog
  taxRate: number; // restaurant-level tax rate (percentage, e.g. 10 = 10%)

  // Demo: modifier presets & per-item option overrides (never exported to Excel).
  modifierPresets: ModifierPreset[];
  itemModifierConfigs: ItemModifierConfig[];

  // Actions - UI
  setActiveTab: (tab: TabType) => void;
  setViewMode: (mode: ViewMode) => void;
  setSelectedMenu: (id: number | null) => void;
  setSelectedCategory: (id: number | null) => void;
  setSelectedItem: (id: number | null) => void;
  setSelectedModifier: (id: number | null) => void;
  setEditingCategory: (id: number | null) => void;
  setEditingMenu: (id: number | null) => void;
  setIsCreatingModifier: (value: boolean) => void;
  setIsCreatingOption: (value: boolean) => void;
  setPendingOption: (option: { optionName: string; posDisplayName: string; isStockAvailable: boolean; isSizeModifier: boolean; } | null) => void;
  
  // Actions - Navigation (cross-tab)
  navigateToItem: (itemId: number) => void;
  navigateToModifier: (modifierId: number) => void;
  
  // Actions - Import/Export
  /** Returns the modifiers whose selection settings were fixed to pass POS validation. */
  importData: (data: ExcelMenuData) => ModifierSelectionFix[];
  exportData: () => ExcelMenuData;
  clearData: () => void;
  startFresh: () => void;
  /** Toggle read-only mode (set by the workspace lock layer). */
  setReadOnly: (flag: boolean) => void;
  /** Snapshot the data slice (no UI state) for saving to a cloud workspace. */
  serializeWorkspace: () => WorkspaceData;
  /** Load a cloud workspace blob into the store, migrating from an older schema if needed. */
  hydrateWorkspace: (data: unknown, schemaVersion: number) => void;
  
  // Actions - Menus
  addMenu: (menu: Menu) => void;
  updateMenu: (id: number, updates: Partial<Menu>) => void;
  deleteMenu: (id: number) => void;
  
  // Actions - Categories
  addCategory: (category: Category) => void;
  updateCategory: (id: number, updates: Partial<Category>) => void;
  deleteCategory: (id: number) => void;
  /** Reorder a category among its siblings (same parentCategoryId, null for root). Renumbers siblings' sortOrder. */
  reorderCategories: (parentId: number | null, fromIndex: number, toIndex: number, menuId?: number) => void;
  
  // Actions - Items
  addItem: (item: Item) => void;
  updateItem: (id: number, updates: Partial<Item>) => void;
  deleteItem: (id: number) => void;
  /** Deep-copy an item (row + ItemModifier + CategoryItem joins). Returns the new id. */
  duplicateItem: (itemId: number) => number | undefined;

  // Actions - Modifiers
  addModifier: (modifier: Modifier) => void;
  updateModifier: (id: number, updates: Partial<Modifier>) => void;
  deleteModifier: (id: number) => void;
  /** Copy a modifier (row + ModifierModifierOption joins); shares options & nested children. */
  duplicateModifier: (modifierId: number) => void;
  
  // Actions - Modifier Options
  addModifierOption: (option: ModifierOption) => void;
  updateModifierOption: (id: number, updates: Partial<ModifierOption>) => void;
  deleteModifierOption: (id: number) => void;
  /**
   * Set an option's surcharge on every join that references it, keeping the
   * option row in sync. The POS allows exactly one price per option row, so this
   * is the only way to price an option without forking it.
   */
  setOptionPriceEverywhere: (optionId: number, price: number) => void;
  /**
   * Give one item its own price for (modifierId, optionId) by forking whatever is
   * shared: the modifier when other items would be dragged along, then the option
   * row so the new price is representable in the POS. Returns the ids the item's
   * price now lives on (unchanged when no fork was needed).
   */
  forkOptionPriceForItem: (args: {
    itemId: number;
    modifierId: number;
    optionId: number;
    price: number;
  }) => { modifierId: number; optionId: number };
  /**
   * Give one modifier its own price for an option, forking the option row when
   * other modifiers share it. Every item using this modifier gets the new price —
   * that's the point of editing a shared modifier in the library. Returns the
   * option id the price now lives on.
   */
  forkOptionPriceForModifier: (args: {
    modifierId: number;
    optionId: number;
    price: number;
  }) => number;
  
  // Actions - Join Tables
  addItemModifier: (itemModifier: ItemModifier) => void;
  removeItemModifier: (modifierId: number, itemId: number) => void;
  reorderItemModifiers: (itemId: number, fromModifierId: number, toModifierId: number) => void;
  setItemModifierOrder: (itemId: number, orderedModifierIds: number[]) => void;
  addModifierModifierOption: (mmo: ModifierModifierOption) => void;
  updateModifierModifierOption: (modifierId: number, optionId: number, updates: Partial<ModifierModifierOption>) => void;
  removeModifierModifierOption: (modifierId: number, optionId: number) => void;
  reorderModifierOptions: (modifierId: number, fromIndex: number, toIndex: number) => void;
  /** Renumber sortOrder for one modifier's options to match the given option-id order (e.g. after an alphabetical sort). */
  setModifierOptionOrder: (modifierId: number, orderedOptionIds: number[]) => void;
  
  // Actions - Category Items (for assigning items to categories)
  addCategoryItem: (categoryItem: CategoryItem) => void;
  removeCategoryItem: (categoryId: number, itemId: number) => void;
  /** Reorder the CategoryItem rows of one category by renumbering their sortOrder. */
  reorderCategoryItems: (categoryId: number, fromIndex: number, toIndex: number) => void;

  // Actions - Category Modifiers
  addCategoryModifier: (categoryId: number, modifierId: number) => void;
  removeCategoryModifier: (categoryId: number, modifierId: number) => void;
  applyCategoryModifiersToOptInItems: (categoryId: number) => void;
  applyCategoryModifiersToAllItems: (categoryId: number) => void;

  // Actions - Modifier Groups
  addModifierGroup: (group: ModifierGroup) => void;
  updateModifierGroup: (id: number, updates: Partial<ModifierGroup>) => void;
  deleteModifierGroup: (id: number) => void;
  addCategoryModifierGroup: (categoryId: number, groupId: number) => void;
  removeCategoryModifierGroup: (categoryId: number, groupId: number) => void;

  // Actions - Allergens & Tags
  addAllergen: (allergen: Allergen) => void;
  updateAllergen: (id: number, updates: Partial<Allergen>) => void;
  deleteAllergen: (id: number) => void;
  addTag: (tag: Tag) => void;
  updateTag: (id: number, updates: Partial<Tag>) => void;
  deleteTag: (id: number) => void;

  // Actions - Custom Taxes
  // Sales categories — returns the id of the created (or matched) row.
  addSalesCategory: (name: string) => number;
  updateSalesCategory: (id: number, updates: Partial<Omit<SalesCategory, 'id' | 'isDefault'>>) => void;
  deleteSalesCategory: (id: number) => void;

  addCustomTax: (tax: CustomTax) => void;
  updateCustomTax: (id: number, updates: Partial<CustomTax>) => void;
  deleteCustomTax: (id: number) => void;

  // Actions - Stations
  addStation: () => number;
  renumberStation: (oldId: number, newId: number) => boolean;
  relabelStation: (id: number, label: string) => void;
  deleteStation: (id: number) => void;
  assignItemToStation: (itemId: number, stationId: number) => void;
  unassignItemFromStation: (itemId: number, stationId: number) => void;
  bulkSetItemsForStation: (stationId: number, itemIds: number[]) => void;

  setTaxRate: (rate: number) => void;

  // Actions - AI Enhancement
  applyAiPatches: (patches: AiPatch[], newStations: string[]) => void;

  // Actions - Bulk Item Update
  bulkUpdateItems: (ids: number[], transform: (item: Item) => Partial<Item>) => void;

  // Actions - Bulk console (multi-entity cascade edits)
  bulkUpdateMenus: (ids: number[], transform: (menu: Menu) => Partial<Menu>) => void;
  bulkUpdateCategories: (ids: number[], transform: (category: Category) => Partial<Category>) => void;
  /** Returns the edited modifiers whose selection settings had to be adjusted. */
  bulkUpdateModifiers: (ids: number[], transform: (modifier: Modifier) => Partial<Modifier>) => ModifierSelectionFix[];
  bulkUpdateModifierOptions: (ids: number[], transform: (option: ModifierOption) => Partial<ModifierOption>) => void;
  /** Update option-surcharge join rows; pairKeys are "modifierId:optionId". */
  bulkUpdateOptionJoins: (pairKeys: string[], transform: (mmo: ModifierModifierOption) => Partial<ModifierModifierOption>) => void;
  bulkAddModifiersToItems: (itemIds: number[], modifierIds: number[]) => void;
  bulkRemoveModifiersFromItems: (itemIds: number[], modifierIds: number[]) => void;
  bulkAddOptionsToModifiers: (modifierIds: number[], optionIds: number[]) => void;
  bulkRemoveOptionsFromModifiers: (modifierIds: number[], optionIds: number[]) => void;

  // Actions - Demo: modifier presets & per-item option overrides
  // Actions return 0 instead of an id when nothing was created (read-only / not found).
  createModifierPreset: (modifierId: number, name: string, overrides?: OptionOverride[]) => number;
  updateModifierPreset: (id: number, updates: Partial<Pick<ModifierPreset, 'name' | 'overrides' | 'sortOrder'>>) => void;
  setPresetOptionOverride: (presetId: number, modifierOptionId: number, patch: OptionOverridePatch) => void;
  /** Items pointing at it get presetId null but keep their own overrides. */
  deleteModifierPreset: (id: number) => void;
  /** Copy named "<name> copy", appended to the modifier's presets. */
  duplicateModifierPreset: (id: number) => number;
  /** Assigning a (different) preset clears the item's own overrides for that modifier. */
  setItemModifierPreset: (itemId: number, modifierId: number, presetId: number | null) => void;
  setItemOptionOverride: (itemId: number, modifierId: number, modifierOptionId: number, patch: OptionOverridePatch) => void;
  /** Clears the item's own overrides, keeps its preset. */
  resetItemModifierOverrides: (itemId: number, modifierId: number) => void;
  /** New preset = current preset's overrides merged with the item's (item wins); assigned to the item. */
  saveItemModifierAsPreset: (itemId: number, modifierId: number, name: string) => number;
  /** Bulk assign; attaches the (top-level) modifier to items that don't have it yet. */
  applyPresetToItems: (presetId: number, itemIds: number[]) => void;

  // Helper - Get next ID
  getNextId: (entity: keyof Pick<MenuState, 'menus' | 'categories' | 'items' | 'modifiers' | 'modifierOptions' | 'modifierGroups' | 'allergens' | 'tags' | 'customTaxes'>) => number;
}

// Helper to generate next ID
const getMaxId = (items: { id: number }[]): number => {
  if (items.length === 0) return 0;
  return Math.max(...items.map(item => item.id));
};

/** Library-facing names cap at 40 chars — the limit the name validators enforce. */
const FORK_NAME_MAX = 40;

/**
 * `Base (cln-<sourceId>)` — the id of the row this was cloned from, so the
 * original is findable at a glance. Only the base is ever trimmed: a truncated
 * id would point at the wrong row.
 */
const buildForkName = (base: string, sourceId: number): string => {
  const suffix = ` (cln-${sourceId})`;
  const room = FORK_NAME_MAX - suffix.length;
  if (base.length <= room) return `${base}${suffix}`;
  return `${base.slice(0, Math.max(1, room - 1)).trimEnd()}…${suffix}`;
};

/**
 * Price one modifier's option, forking the option row first if any other modifier
 * shares it. The POS stores the surcharge on the option row, so two modifiers
 * cannot disagree about a price without a second row to hold it. Only the
 * library-facing `optionName` gets tagged — guest-facing names are copied verbatim.
 * Pure: returns new arrays plus the option id the price ended up on.
 */
const priceOptionForModifier = ({
  modifierId, optionId, price, modifierOptions, joins,
}: {
  modifierId: number;
  optionId: number;
  price: number;
  modifierOptions: ModifierOption[];
  joins: ModifierModifierOption[];
}): { optionId: number; modifierOptions: ModifierOption[]; joins: ModifierModifierOption[] } => {
  const nextOptions = [...modifierOptions];
  const referencingModifiers = new Set(
    joins.filter((j) => j.modifierOptionId === optionId).map((j) => j.modifierId),
  );
  const source = nextOptions.find((o) => o.id === optionId);

  if (referencingModifiers.size > 1 && source) {
    const forkId = getMaxId(nextOptions) + 1;
    nextOptions.push({
      ...source,
      id: forkId,
      optionName: buildForkName(source.optionName, source.id),
      posDisplayName: source.posDisplayName || source.optionName,
      price,
    });
    return {
      optionId: forkId,
      modifierOptions: nextOptions,
      joins: joins.map((j) =>
        j.modifierId === modifierId && j.modifierOptionId === optionId
          ? { ...j, modifierOptionId: forkId, maxLimit: price }
          : j,
      ),
    };
  }

  // Nothing else shared the row — price it in place, keeping the option row's own
  // `price` in step since that's what the exporter and the POS read.
  const idx = nextOptions.findIndex((o) => o.id === optionId);
  if (idx !== -1) nextOptions[idx] = { ...nextOptions[idx], price };
  return {
    optionId,
    modifierOptions: nextOptions,
    joins: joins.map((j) =>
      j.modifierId === modifierId && j.modifierOptionId === optionId
        ? { ...j, maxLimit: price }
        : j,
    ),
  };
};

/** When a category is removed, subcategories that pointed at it must go too. */
const expandCategoryDescendants = (rootIds: number[], categories: Category[]): Set<number> => {
  const set = new Set(rootIds);
  let changed = true;
  while (changed) {
    changed = false;
    for (const c of categories) {
      if (c.parentCategoryId != null && set.has(c.parentCategoryId) && !set.has(c.id)) {
        set.add(c.id);
        changed = true;
      }
    }
  }
  return set;
};

/** Current schema version. Bump + add a migration in runMigrations when the data shape changes. */
export const STORE_VERSION = 25;

/** The data fields that make up a saved workspace (everything except UI state). */
export const WORKSPACE_DATA_KEYS = [
  'menus', 'categories', 'items', 'itemModifiers', 'categoryModifierGroups',
  'categoryModifiers', 'categoryItems', 'itemModifierGroups', 'modifierGroups',
  'modifiers', 'modifierOptions', 'modifierModifierOptions', 'allergens', 'tags',
  'salesCategories', 'customTaxes', 'stations', 'taxRate',
  'modifierPresets', 'itemModifierConfigs',
] as const;

export type WorkspaceData = Pick<MenuState, typeof WORKSPACE_DATA_KEYS[number]>;

/** A blank workspace blob for a brand-new project (one empty "Main Menu"). */
export function createFreshWorkspaceData(): WorkspaceData {
  return {
    menus: [{
      id: 1,
      menuName: 'Main Menu',
      posDisplayName: 'Main Menu',
      posButtonColor: DEFAULT_MENU_COLOR,
      picture: '',
      sortOrder: 1,
    }],
    categories: [],
    items: [],
    itemModifiers: [],
    categoryModifierGroups: [],
    categoryModifiers: [],
    categoryItems: [],
    itemModifierGroups: [],
    modifierGroups: [],
    modifiers: [],
    modifierOptions: [],
    modifierModifierOptions: [],
    allergens: [],
    tags: [...SYSTEM_TAGS],
    salesCategories: freshSalesCategories(),
    customTaxes: [],
    stations: [],
    taxRate: 10,
    modifierPresets: [],
    itemModifierConfigs: [],
  };
}

/**
 * Upgrade a persisted/blob state from an older schema version to the current one.
 * Shared by the (session) persist middleware and the Supabase workspace hydrator,
 * so cloud-stored blobs upgrade on load exactly like local ones.
 */
export function runMigrations(persisted: unknown, fromVersion: number): MenuState {
  const state = persisted as Record<string, unknown>;

  if (fromVersion < 2) {
    // Migrate items: replace old visibility + timing fields with new ones
    const { parseDaySchedules, serializeDaySchedules, defaultVisibility } =
      require('@/lib/visibility') as typeof import('@/lib/visibility');

    if (Array.isArray(state.items)) {
      state.items = (state.items as Record<string, unknown>[]).map((item) => {
        const vis = defaultVisibility();
        if (typeof item.visibilityPos === 'boolean')   vis.visibilityPos   = item.visibilityPos;
        if (typeof item.visibilityKiosk === 'boolean') vis.visibilityKiosk = item.visibilityKiosk;
        const online = typeof item.visibilityOnline === 'boolean' ? item.visibilityOnline : true;
        const third  = typeof item.visibilityThirdParty === 'boolean' ? item.visibilityThirdParty : true;
        vis.visibilityQr        = typeof item.visibilityQr        === 'boolean' ? item.visibilityQr        : online;
        vis.visibilityWebsite   = typeof item.visibilityWebsite   === 'boolean' ? item.visibilityWebsite   : online;
        vis.visibilityMobileApp = typeof item.visibilityMobileApp === 'boolean' ? item.visibilityMobileApp : online;
        vis.visibilityDoordash  = typeof item.visibilityDoordash  === 'boolean' ? item.visibilityDoordash  : third;

        const daySchedules = typeof item.daySchedules === 'string' && item.daySchedules
          ? item.daySchedules
          : serializeDaySchedules(parseDaySchedules(
              undefined,
              typeof item.availableDays      === 'string' ? item.availableDays      : undefined,
              typeof item.availableTimeStart === 'string' ? item.availableTimeStart : undefined,
              typeof item.availableTimeEnd   === 'string' ? item.availableTimeEnd   : undefined,
            ));

        // Strip the legacy combined fields off the source row first, then spread
        // the resolved `vis` last so the current channel set (incl. the standalone
        // visibilityOnline channel) is never removed by these deletes.
        const cleaned: Record<string, unknown> = { ...item, daySchedules };
        delete cleaned.visibilityOnline;
        delete cleaned.visibilityThirdParty;
        delete cleaned.availableDays;
        delete cleaned.availableTimeStart;
        delete cleaned.availableTimeEnd;
        return { ...cleaned, ...vis };
      });
    }

    if (Array.isArray(state.modifiers)) {
      const { defaultVisibility: dv } = require('@/lib/visibility') as typeof import('@/lib/visibility');
      state.modifiers = (state.modifiers as Record<string, unknown>[]).map((mod) => ({
        ...dv(),
        ...mod,
      }));
    }

    if (Array.isArray(state.modifierOptions)) {
      const { defaultVisibility: dv } = require('@/lib/visibility') as typeof import('@/lib/visibility');
      state.modifierOptions = (state.modifierOptions as Record<string, unknown>[]).map((opt) => ({
        ...dv(),
        ...opt,
      }));
    }
  }

  if (fromVersion < 3) {
    // Migrate stations: convert any string tokens in item.stationIds to numeric IDs
    // and build a Station[] catalog in state.stations.
    const tokenToId = new Map<string, number>();
    let nextId = 1;

    // First pass: claim IDs for already-numeric tokens
    if (Array.isArray(state.items)) {
      for (const item of state.items as Record<string, unknown>[]) {
        const csv = typeof item.stationIds === 'string' ? item.stationIds : '';
        for (const raw of csv.split(',')) {
          const token = raw.trim();
          if (!token || tokenToId.has(token)) continue;
          const n = parseInt(token, 10);
          if (!isNaN(n) && n > 0 && String(n) === token) {
            tokenToId.set(token, n);
            if (n >= nextId) nextId = n + 1;
          }
        }
      }
    }

    // Second pass: assign new IDs to non-numeric tokens
    if (Array.isArray(state.items)) {
      for (const item of state.items as Record<string, unknown>[]) {
        const csv = typeof item.stationIds === 'string' ? item.stationIds : '';
        for (const raw of csv.split(',')) {
          const token = raw.trim();
          if (!token || tokenToId.has(token)) continue;
          tokenToId.set(token, nextId++);
        }
      }
    }

    // Build Station catalog
    const stationCatalog: Array<{ id: number; name: string }> = [];
    tokenToId.forEach((numId, token) => {
      const n = parseInt(token, 10);
      const isNumeric = !isNaN(n) && String(n) === token;
      stationCatalog.push({ id: numId, name: isNumeric ? `Station ${numId}` : token });
    });
    stationCatalog.sort((a, b) => a.id - b.id);
    state.stations = stationCatalog;

    // Rewrite item stationIds to numeric CSV
    if (Array.isArray(state.items)) {
      state.items = (state.items as Record<string, unknown>[]).map((item) => {
        const csv = typeof item.stationIds === 'string' ? item.stationIds : '';
        if (!csv.trim()) return item;
        const numericIds = Array.from(
          new Set(
            csv.split(',')
              .map((r) => r.trim())
              .filter(Boolean)
              .map((t) => tokenToId.get(t))
              .filter((n): n is number => n !== undefined),
          ),
        ).sort((a, b) => a - b);
        return { ...item, stationIds: numericIds.join(',') };
      });
    }
  }

  if (fromVersion < 4) {
    // Add maxQtyPerOption (default 1) to all ModifierModifierOption records
    if (Array.isArray(state.modifierModifierOptions)) {
      state.modifierModifierOptions = (state.modifierModifierOptions as Record<string, unknown>[]).map((mmo) => ({
        ...mmo,
        maxQtyPerOption: typeof mmo.maxQtyPerOption === 'number' ? mmo.maxQtyPerOption : 1,
      }));
    }
  }

  if (fromVersion < 5) {
    // Add visibility fields (default true) to all Category records
    if (Array.isArray(state.categories)) {
      state.categories = (state.categories as Record<string, unknown>[]).map((cat) => ({
        visibilityPos: true,
        visibilityKiosk: true,
        visibilityQr: true,
        visibilityWebsite: true,
        visibilityMobileApp: true,
        visibilityDoordash: true,
        ...cat,
      }));
    }
  }

  if (fromVersion < 6) {
    // Add daySchedules (all days enabled, no time restriction) to all Category records
    const { serializeDaySchedules, defaultDaySchedules } =
      require('@/lib/visibility') as typeof import('@/lib/visibility');
    if (Array.isArray(state.categories)) {
      state.categories = (state.categories as Record<string, unknown>[]).map((cat) => ({
        daySchedules: serializeDaySchedules(defaultDaySchedules()),
        ...cat,
      }));
    }
  }

  if (fromVersion < 7) {
    // Add visibility fields + daySchedules to all Menu records
    const { serializeDaySchedules, defaultDaySchedules } =
      require('@/lib/visibility') as typeof import('@/lib/visibility');
    if (Array.isArray(state.menus)) {
      state.menus = (state.menus as Record<string, unknown>[]).map((menu) => ({
        visibilityPos: true,
        visibilityKiosk: true,
        visibilityQr: true,
        visibilityWebsite: true,
        visibilityMobileApp: true,
        visibilityDoordash: true,
        daySchedules: serializeDaySchedules(defaultDaySchedules()),
        ...menu,
      }));
    }
  }

  if (fromVersion < 8) {
    const { parseGroupSchedules, serializeGroupSchedules } =
      require('@/lib/visibility') as typeof import('@/lib/visibility');
    const migrate = (entity: Record<string, unknown>) => {
      if (entity.daySchedulesByGroup) return entity;
      return {
        ...entity,
        daySchedulesByGroup: serializeGroupSchedules(
          parseGroupSchedules(
            undefined,
            typeof entity.daySchedules === 'string' ? entity.daySchedules : undefined,
          ),
        ),
      };
    };
    if (Array.isArray(state.items))      state.items      = (state.items      as Record<string, unknown>[]).map(migrate);
    if (Array.isArray(state.categories)) state.categories = (state.categories as Record<string, unknown>[]).map(migrate);
    if (Array.isArray(state.menus))      state.menus      = (state.menus      as Record<string, unknown>[]).map(migrate);
  }

  if (fromVersion < 9) {
    // Seed system tags (e.g. Alcohol) into any existing persisted store
    const tags = Array.isArray(state.tags) ? (state.tags as Record<string, unknown>[]) : [];
    const existingIds = new Set(tags.map((t) => t.id));
    const missing = SYSTEM_TAGS.filter((st) => !existingIds.has(st.id));
    state.tags = [...tags, ...missing];
  }

  if (fromVersion < 10) {
    // Backfill modType from isOptional for modifiers created before push-modifier support
    if (Array.isArray(state.modifiers)) {
      state.modifiers = (state.modifiers as Record<string, unknown>[]).map((m) => {
        if (m.modType) return m;
        const iso = typeof m.isOptional === 'string' ? m.isOptional : '';
        const modType = iso === 'Required' || iso === 'Select one' ? 'Required' : 'Optional';
        return { ...m, modType };
      });
    }
  }

  if (fromVersion < 11) {
    // Backfill salesTax: true for all existing items
    if (Array.isArray(state.items)) {
      state.items = (state.items as Record<string, unknown>[]).map((item) =>
        typeof item.salesTax === 'boolean' ? item : { ...item, salesTax: true },
      );
    }
  }

  if (fromVersion < 12) {
    // Backfill 3PO delivery prices (0 = unset) on items and price (0) on modifier options
    if (Array.isArray(state.items)) {
      state.items = (state.items as Record<string, unknown>[]).map((item) => ({
        doordashPrice: 0,
        uberEatsPrice: 0,
        grubHubPrice: 0,
        ...item,
      }));
    }
    if (Array.isArray(state.modifierOptions)) {
      state.modifierOptions = (state.modifierOptions as Record<string, unknown>[]).map((o) => ({
        price: 0,
        ...o,
      }));
    }
  }

  if (fromVersion < 13) {
    // Backfill the Menu Board channel (default visible) on every entity that carries visibility.
    const addMenuBoard = (arr: unknown) =>
      Array.isArray(arr)
        ? (arr as Record<string, unknown>[]).map((e) =>
            typeof e.visibilityMenuBoard === 'boolean' ? e : { ...e, visibilityMenuBoard: true })
        : arr;
    state.menus = addMenuBoard(state.menus);
    state.categories = addMenuBoard(state.categories);
    state.items = addMenuBoard(state.items);
    state.modifiers = addMenuBoard(state.modifiers);
    state.modifierOptions = addMenuBoard(state.modifierOptions);
  }

  if (fromVersion < 14) {
    // The 'stats' tab was replaced by 'settings'. A persisted activeTab of
    // 'stats' would leave MainContent with no matching route (blank screen).
    if (state.activeTab === 'stats') state.activeTab = 'settings';
  }

  if (fromVersion < 15) {
    // Snap menu/category colors to the POS-allowed palette. Older data used
    // arbitrary Tailwind colors (#f97316, #6366f1, …) the POS importer rejects.
    const { snapToMenuColor, snapToCategoryColor } =
      require('@/lib/posColors') as typeof import('@/lib/posColors');
    if (Array.isArray(state.menus)) {
      state.menus = (state.menus as Record<string, unknown>[]).map((m) => ({
        ...m,
        posButtonColor: snapToMenuColor(typeof m.posButtonColor === 'string' ? m.posButtonColor : ''),
      }));
    }
    if (Array.isArray(state.categories)) {
      state.categories = (state.categories as Record<string, unknown>[]).map((c) => ({
        ...c,
        color: snapToCategoryColor(typeof c.color === 'string' ? c.color : ''),
      }));
    }
  }

  if (fromVersion < 16) {
    // Add the custom-taxes catalog. Existing items keep customTaxId undefined
    // (standard rate), so no per-item backfill is required.
    if (!Array.isArray(state.customTaxes)) state.customTaxes = [];
  }

  if (fromVersion < 17) {
    // Category-level allergens (cascade to items). Backfill an empty allergen
    // list on categories and default item inheritance on, matching the
    // inheritTagsFromCategory / inheritModifiersFromCategory pattern.
    if (Array.isArray(state.categories)) {
      state.categories = (state.categories as Record<string, unknown>[]).map((c) => ({
        ...c,
        allergenIds: typeof c.allergenIds === 'string' ? c.allergenIds : '',
      }));
    }
    if (Array.isArray(state.items)) {
      state.items = (state.items as Record<string, unknown>[]).map((i) => ({
        ...i,
        inheritAllergensFromCategory:
          typeof i.inheritAllergensFromCategory === 'boolean' ? i.inheritAllergensFromCategory : true,
      }));
    }
  }

  if (fromVersion < 18) {
    // Per-item visibility override. Existing items keep their own visibility
    // (inherit = false) so nothing changes; new items default to inherit=true.
    if (Array.isArray(state.items)) {
      state.items = (state.items as Record<string, unknown>[]).map((i) => ({
        ...i,
        inheritVisibilityFromCategory:
          typeof i.inheritVisibilityFromCategory === 'boolean' ? i.inheritVisibilityFromCategory : false,
      }));
    }
  }

  if (fromVersion < 19) {
    // Backfill the Online (Off-Prem) and Nugget (On-Prem) channels — both default
    // visible — on every entity that carries visibility. MPOS also moved Off-Prem →
    // On-Prem, but group membership is resolved at runtime from VISIBILITY_CHANNELS
    // (no field rename needed).
    const backfillChannels = (arr: unknown) =>
      Array.isArray(arr)
        ? (arr as Record<string, unknown>[]).map((e) => {
            const next = { ...e };
            if (typeof next.visibilityOnline !== 'boolean') next.visibilityOnline = true;
            if (typeof next.visibilityNugget !== 'boolean') next.visibilityNugget = true;
            return next;
          })
        : arr;
    state.menus = backfillChannels(state.menus);
    state.categories = backfillChannels(state.categories);
    state.items = backfillChannels(state.items);
    state.modifiers = backfillChannels(state.modifiers);
    state.modifierOptions = backfillChannels(state.modifierOptions);
  }

  if (fromVersion < 20) {
    // isSpecialRequest (the POS "Special Instructions" checkbox) was created as
    // false with no way to turn it on, so every existing item exported with the
    // box unchecked. The POS default is on — force it.
    if (Array.isArray(state.items)) {
      state.items = (state.items as Record<string, unknown>[]).map((i) => ({ ...i, isSpecialRequest: true }));
    }
  }

  if (fromVersion < 21) {
    // Sale categories became an id-bearing catalog (they were free text before).
    // Seed the POS defaults, promote any name items already use into a custom
    // row, then stamp every item with the matching saleCategoryId.
    const catalog = freshSalesCategories();
    const items = Array.isArray(state.items) ? (state.items as Record<string, unknown>[]) : [];
    for (const item of items) {
      const name = typeof item.saleCategory === 'string' ? item.saleCategory.trim() : '';
      if (!name) continue;
      if (catalog.some((c) => c.name.toLowerCase() === name.toLowerCase())) continue;
      catalog.push({ id: nextSaleCategoryId(catalog), name, isDefault: false });
    }
    state.salesCategories = catalog;
    state.items = items.map((item) => {
      const match = resolveSaleCategory(
        catalog,
        undefined,
        typeof item.saleCategory === 'string' ? item.saleCategory : undefined,
      );
      return { ...item, saleCategory: match.name, saleCategoryId: match.id };
    });
  }

  if (fromVersion < 22) {
    // Catering became a real On-Prem channel (it was a POS token we dropped on
    // import). Existing entities predate the checkbox, so default it visible.
    const backfillCatering = (arr: unknown) =>
      Array.isArray(arr)
        ? (arr as Record<string, unknown>[]).map((e) =>
            typeof e.visibilityCatering === 'boolean' ? e : { ...e, visibilityCatering: true })
        : arr;
    state.menus = backfillCatering(state.menus);
    state.categories = backfillCatering(state.categories);
    state.items = backfillCatering(state.items);
    state.modifiers = backfillCatering(state.modifiers);
    state.modifierOptions = backfillCatering(state.modifierOptions);
  }

  if (fromVersion < 23) {
    // "Switch to Flat Options" used to clear only the parent's modifierIds, so
    // its children kept parentModifierId and still resolved as nested — and the
    // exporter dropped their item links. A parent with an empty modifierIds that
    // has options of its own is flat: unlink any modifier still pointing at it.
    const mods = Array.isArray(state.modifiers) ? (state.modifiers as Record<string, unknown>[]) : [];
    const mmos = Array.isArray(state.modifierModifierOptions) ? (state.modifierModifierOptions as Record<string, unknown>[]) : [];
    const opts = Array.isArray(state.modifierOptions) ? (state.modifierOptions as Record<string, unknown>[]) : [];
    const flatParentIds = new Set(
      mods
        .filter((m) => !String(m.modifierIds ?? '').trim())
        .map((m) => m.id)
        .filter((id) => mmos.some((mmo) => mmo.modifierId === id) || opts.some((o) => o.parentModifierId === id)),
    );
    state.modifiers = mods.map((m) =>
      flatParentIds.has(m.parentModifierId) ? { ...m, parentModifierId: 0, isNested: false } : m);
  }

  if (fromVersion < 24) {
    // Demo: modifier presets & per-item option overrides start empty.
    if (!Array.isArray(state.modifierPresets)) state.modifierPresets = [];
    if (!Array.isArray(state.itemModifierConfigs)) state.itemModifierConfigs = [];
  }

  if (fromVersion < 25) {
    // v15 left empty colors empty, and imports kept producing them. They export
    // as blank cells, which the POS fills with off-palette greys.
    if (Array.isArray(state.menus)) {
      state.menus = (state.menus as Record<string, unknown>[]).map((m) => ({
        ...m,
        posButtonColor: snapToMenuColor(typeof m.posButtonColor === 'string' ? m.posButtonColor : ''),
      }));
    }
    if (Array.isArray(state.categories)) {
      state.categories = (state.categories as Record<string, unknown>[]).map((c) => ({
        ...c,
        color: snapToCategoryColor(typeof c.color === 'string' ? c.color : ''),
      }));
    }
  }

  return persisted as MenuState;
}

/** Visibility channel + schedule fields copied when an item inherits from its category. */
const VISIBILITY_FIELDS = [
  'visibilityPos', 'visibilityKiosk', 'visibilityMenuBoard', 'visibilityQr',
  'visibilityWebsite', 'visibilityOnline', 'visibilityMobileApp', 'visibilityNugget',
  'visibilityCatering', 'visibilityDoordash',
  'daySchedules', 'daySchedulesByGroup',
] as const;

/**
 * Resolve per-item visibility inheritance for export: an item with
 * inheritVisibilityFromCategory copies its (primary) category's channels +
 * schedule so the exported row carries concrete values. Keeps excelExporter
 * untouched — it just reads the item's own fields as always.
 */
function resolveItemVisibilityForExport(
  items: Item[],
  categories: Category[],
  categoryItems: CategoryItem[],
): Item[] {
  const categoryById = new Map(categories.map((c) => [c.id, c]));
  return items.map((item) => {
    if (item.inheritVisibilityFromCategory !== true) return item;
    const catEntry = categoryItems.find((ci) => ci.itemId === item.id);
    const category = catEntry ? categoryById.get(catEntry.categoryId) : undefined;
    if (!category) return item;
    const resolved = { ...item };
    for (const key of VISIBILITY_FIELDS) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (resolved as any)[key] = (category as any)[key];
    }
    return resolved;
  });
}

export const useMenuStore = create<MenuState>()(
  persist(
    (set, get) => ({
      // Initial UI State
      activeTab: 'menu-builder',
      viewMode: 'tree',
      selectedMenuId: null,
      selectedCategoryId: null,
      selectedItemId: null,
      selectedModifierId: null,
      editingCategoryId: null,
      editingMenuId: null,
      isDataLoaded: false,
      isReadOnly: false,
      isCreatingModifier: false,
      isCreatingOption: false,
      pendingOption: null,
      
      // Initial Data (empty - will be populated from Excel import)
      menus: [],
      categories: [],
      items: [],
      itemModifiers: [],
      categoryModifierGroups: [],
      categoryModifiers: [],
      categoryItems: [],
      itemModifierGroups: [],
      modifierGroups: [],
      modifiers: [],
      modifierOptions: [],
      modifierModifierOptions: [],
      allergens: [],
      tags: [...SYSTEM_TAGS],
      salesCategories: freshSalesCategories(),
      customTaxes: [],
      stations: [],
      taxRate: 10,
      modifierPresets: [],
      itemModifierConfigs: [],

      // UI Actions
      setActiveTab: (tab) => set({ activeTab: tab }),
      setViewMode: (mode) =>
        set(
          mode === 'pos-preview'
            ? {
                viewMode: mode,
                selectedModifierId: null,
                isCreatingModifier: false,
                isCreatingOption: false,
              }
            : { viewMode: mode },
        ),
      setSelectedMenu: (id) => set({ selectedMenuId: id, selectedCategoryId: null, selectedItemId: null }),
      setSelectedCategory: (id) => set({ selectedCategoryId: id }),
      setSelectedItem: (id) => set({ selectedItemId: id, editingCategoryId: null, editingMenuId: null }),
      setSelectedModifier: (id) => set({ selectedModifierId: id }),
      setEditingCategory: (id) => set({ editingCategoryId: id, selectedItemId: null, editingMenuId: null }),
      setEditingMenu: (id) => set({ editingMenuId: id, selectedItemId: null, editingCategoryId: null }),
      setIsCreatingModifier: (value) => set({ isCreatingModifier: value }),
      setIsCreatingOption: (value) => set({ isCreatingOption: value }),
      setPendingOption: (option) => set({ pendingOption: option }),
      
      // Navigation Actions (cross-tab)
      navigateToItem: (itemId) => {
        const state = get();
        // Find which category this item belongs to
        const categoryItem = state.categoryItems.find(ci => ci.itemId === itemId);
        if (categoryItem) {
          // Find which menu this category belongs to
          const category = state.categories.find(c => c.id === categoryItem.categoryId);
          if (category?.menuIds) {
            const menuIds = category.menuIds.split(',').map(id => parseInt(id.trim())).filter(id => !isNaN(id));
            if (menuIds.length > 0) {
              set({ 
                activeTab: 'menu-builder',
                selectedMenuId: menuIds[0],
                selectedCategoryId: categoryItem.categoryId,
                selectedItemId: itemId,
              });
              return;
            }
          }
        }
        // Fallback: just switch to menu builder and select item
        set({ 
          activeTab: 'menu-builder',
          selectedItemId: itemId,
        });
      },
      navigateToModifier: (modifierId) => set({ 
        activeTab: 'modifier-library',
        selectedModifierId: modifierId,
      }),
      
      // Import/Export Actions
      importData: (data) => {
        if (get().isReadOnly) return [];
        const selection = normalizeModifierSelections(data.modifiers, data.modifierModifierOptions);
        // Derive station catalog from numeric stationIds on items
        const numericIdSet = new Set<number>();
        data.items.forEach((item) => {
          parseStationIdsCsv(item.stationIds).forEach((n) => numericIdSet.add(n));
        });
        const stations: Station[] = Array.from(numericIdSet)
          .sort((a, b) => a - b)
          .map((id) => ({ id }));

        // Sale categories: start from the imported catalog (POS defaults when the
        // file predates the sheet), then promote any item sale-category name the
        // catalog is missing so no item points at a non-existent id.
        const salesCategories: SalesCategory[] =
          data.salesCategories && data.salesCategories.length > 0
            ? data.salesCategories.map((c) => ({ ...c }))
            : freshSalesCategories();
        for (const item of data.items) {
          const name = (item.saleCategory || '').trim();
          if (!name) continue;
          if (salesCategories.some((c) => c.name.toLowerCase() === name.toLowerCase())) continue;
          salesCategories.push({ id: nextSaleCategoryId(salesCategories), name, isDefault: false });
        }
        const reconciledItems = data.items.map((item) => {
          const match = resolveSaleCategory(salesCategories, item.saleCategoryId, item.saleCategory);
          return { ...item, saleCategory: match.name, saleCategoryId: match.id };
        });

        set({
          menus: data.menus.map((m) => ({ ...m, posButtonColor: snapToMenuColor(m.posButtonColor) })),
          categories: data.categories.map((c) => ({ ...c, color: snapToCategoryColor(c.color) })),
          itemModifiers: data.itemModifiers,
          categoryModifierGroups: data.categoryModifierGroups,
          categoryModifiers: data.categoryModifiers,
          categoryItems: data.categoryItems,
          itemModifierGroups: data.itemModifierGroups,
          modifierGroups: data.modifierGroups,
          modifiers: selection.modifiers,
          modifierOptions: data.modifierOptions,
          modifierModifierOptions: selection.modifierModifierOptions,
          allergens: data.allergens,
          tags: (() => {
            const importedIds = new Set(data.tags.map((t) => t.id));
            const missing = SYSTEM_TAGS.filter((st) => !importedIds.has(st.id));
            return [...data.tags, ...missing];
          })(),
          salesCategories,
          items: reconciledItems,
          customTaxes: data.customTaxes ?? [],
          stations,
          modifierPresets: [],
          itemModifierConfigs: [],
          isDataLoaded: true,
          selectedMenuId: data.menus.length > 0 ? data.menus[0].id : null,
        });
        return selection.report;
      },
      
      exportData: () => {
        const state = get();
        return {
          menus: state.menus,
          categories: state.categories,
          // Bake inherited visibility into item rows (see resolveItemVisibilityForExport).
          items: resolveItemVisibilityForExport(state.items, state.categories, state.categoryItems),
          itemModifiers: state.itemModifiers,
          categoryModifierGroups: state.categoryModifierGroups,
          categoryModifiers: state.categoryModifiers,
          categoryItems: state.categoryItems,
          itemModifierGroups: state.itemModifierGroups,
          modifierGroups: state.modifierGroups,
          modifiers: state.modifiers,
          modifierOptions: state.modifierOptions,
          modifierModifierOptions: state.modifierModifierOptions,
          allergens: state.allergens,
          tags: state.tags,
          salesCategories: state.salesCategories,
          customTaxes: state.customTaxes,
        };
      },

      serializeWorkspace: () => {
        const state = get();
        const data = {} as WorkspaceData;
        for (const key of WORKSPACE_DATA_KEYS) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (data as any)[key] = state[key];
        }
        return data;
      },

      hydrateWorkspace: (data, schemaVersion) => {
        const migrated = runMigrations(
          { ...(data as Record<string, unknown>) },
          schemaVersion,
        ) as unknown as WorkspaceData;
        const next = {} as Partial<MenuState>;
        for (const key of WORKSPACE_DATA_KEYS) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (next as any)[key] = (migrated as any)[key];
        }
        // Demo override layer: tolerate blobs that never carried it.
        next.modifierPresets = next.modifierPresets ?? [];
        next.itemModifierConfigs = next.itemModifierConfigs ?? [];
        set({
          ...next,
          isDataLoaded: true,
          // Reset transient selections so a freshly-loaded workspace starts clean.
          selectedMenuId: (next.menus && next.menus[0]?.id) ?? null,
          selectedCategoryId: null,
          selectedItemId: null,
          selectedModifierId: null,
        });
      },

      setReadOnly: (flag) => set({ isReadOnly: flag }),

      clearData: () => {
        if (get().isReadOnly) return;
        set({
        menus: [],
        categories: [],
        items: [],
        itemModifiers: [],
        categoryModifierGroups: [],
        categoryModifiers: [],
        categoryItems: [],
        itemModifierGroups: [],
        modifierGroups: [],
        modifiers: [],
        modifierOptions: [],
        modifierModifierOptions: [],
        allergens: [],
        tags: [],
        salesCategories: freshSalesCategories(),
        customTaxes: [],
        stations: [],
        modifierPresets: [],
        itemModifierConfigs: [],
        isDataLoaded: false,
        selectedMenuId: null,
        selectedCategoryId: null,
        selectedItemId: null,
        selectedModifierId: null,
        });
      },

      startFresh: () => { if (get().isReadOnly) return;
        const { defaultVisibility: dv } = require('@/lib/visibility') as typeof import('@/lib/visibility');
        set({
        menus: [{
          id: 1,
          menuName: 'Main Menu',
          posDisplayName: 'Main Menu',
          posButtonColor: DEFAULT_MENU_COLOR,
          picture: '',
          sortOrder: 1,
          ...dv(),
        }],
        categories: [],
        items: [],
        itemModifiers: [],
        categoryModifierGroups: [],
        categoryModifiers: [],
        categoryItems: [],
        itemModifierGroups: [],
        modifierGroups: [],
        modifiers: [],
        modifierOptions: [],
        modifierModifierOptions: [],
        allergens: [],
        tags: [],
        salesCategories: freshSalesCategories(),
        customTaxes: [],
        stations: [],
        modifierPresets: [],
        itemModifierConfigs: [],
        isDataLoaded: true,
        selectedMenuId: 1,
        selectedCategoryId: null,
        selectedItemId: null,
        selectedModifierId: null,
      }); },

      // Demo: modifier presets & per-item option overrides
      createModifierPreset: (modifierId, name, overrides = []) => {
        const state = get();
        if (state.isReadOnly) return 0;
        const id = getMaxId(state.modifierPresets) + 1;
        const sortOrder = state.modifierPresets
          .filter((p) => p.modifierId === modifierId)
          .reduce((m, p) => Math.max(m, p.sortOrder), -1) + 1;
        set((s) => ({
          modifierPresets: [
            ...s.modifierPresets,
            { id, modifierId, name, overrides: normalizeOverrides(overrides), sortOrder },
          ],
        }));
        return id;
      },

      updateModifierPreset: (id, updates) =>
        set((state) => {
          if (state.isReadOnly) return {};
          return {
            modifierPresets: state.modifierPresets.map((p) =>
              p.id === id
                ? {
                    ...p,
                    ...updates,
                    ...(updates.overrides ? { overrides: normalizeOverrides(updates.overrides) } : {}),
                  }
                : p,
            ),
          };
        }),

      setPresetOptionOverride: (presetId, modifierOptionId, patch) =>
        set((state) => {
          if (state.isReadOnly) return {};
          return {
            modifierPresets: state.modifierPresets.map((p) =>
              p.id === presetId
                ? { ...p, overrides: applyOverridePatch(p.overrides, modifierOptionId, patch) }
                : p,
            ),
          };
        }),

      deleteModifierPreset: (id) =>
        set((state) => {
          if (state.isReadOnly) return {};
          return {
            modifierPresets: state.modifierPresets.filter((p) => p.id !== id),
            itemModifierConfigs: normalizeConfigs(
              state.itemModifierConfigs.map((c) => (c.presetId === id ? { ...c, presetId: null } : c)),
            ),
          };
        }),

      duplicateModifierPreset: (id) => {
        const source = get().modifierPresets.find((p) => p.id === id);
        if (!source) return 0;
        return get().createModifierPreset(
          source.modifierId,
          `${source.name} copy`,
          source.overrides.map((o) => ({ ...o })),
        );
      },

      setItemModifierPreset: (itemId, modifierId, presetId) =>
        set((state) => {
          if (state.isReadOnly) return {};
          if (presetId !== null) {
            const preset = state.modifierPresets.find((p) => p.id === presetId);
            if (!preset || preset.modifierId !== modifierId) return {};
          }
          const current = getItemModifierConfig(state.itemModifierConfigs, itemId, modifierId);
          // Re-picking the preset already assigned keeps the item's customizations.
          if ((current?.presetId ?? null) === presetId) return {};
          return {
            itemModifierConfigs: upsertItemModifierConfig(
              state.itemModifierConfigs, itemId, modifierId,
              // A newly assigned preset is a fresh start; unassigning keeps the item's own overrides.
              (c) => ({ ...c, presetId, overrides: presetId !== null ? [] : c.overrides }),
            ),
          };
        }),

      setItemOptionOverride: (itemId, modifierId, modifierOptionId, patch) =>
        set((state) => {
          if (state.isReadOnly) return {};
          return {
            itemModifierConfigs: upsertItemModifierConfig(
              state.itemModifierConfigs, itemId, modifierId,
              (c) => ({ ...c, overrides: applyOverridePatch(c.overrides, modifierOptionId, patch) }),
            ),
          };
        }),

      resetItemModifierOverrides: (itemId, modifierId) =>
        set((state) => {
          if (state.isReadOnly) return {};
          if (!getItemModifierConfig(state.itemModifierConfigs, itemId, modifierId)) return {};
          return {
            itemModifierConfigs: upsertItemModifierConfig(
              state.itemModifierConfigs, itemId, modifierId,
              (c) => ({ ...c, overrides: [] }),
            ),
          };
        }),

      saveItemModifierAsPreset: (itemId, modifierId, name) => {
        const state = get();
        if (state.isReadOnly) return 0;
        const config = getItemModifierConfig(state.itemModifierConfigs, itemId, modifierId);
        const currentPreset = config?.presetId != null
          ? state.modifierPresets.find((p) => p.id === config.presetId && p.modifierId === modifierId)
          : undefined;
        const overrides = mergeOverrides(currentPreset?.overrides ?? [], config?.overrides ?? []);
        const presetId = get().createModifierPreset(modifierId, name, overrides);
        set((s) => ({
          itemModifierConfigs: upsertItemModifierConfig(
            s.itemModifierConfigs, itemId, modifierId,
            (c) => ({ ...c, presetId, overrides: [] }),
          ),
        }));
        return presetId;
      },

      applyPresetToItems: (presetId, itemIds) =>
        set((state) => {
          if (state.isReadOnly) return {};
          const preset = state.modifierPresets.find((p) => p.id === presetId);
          if (!preset) return {};
          const { modifierId } = preset;
          // Nested children can't be linked to items directly (POS rule) — they're
          // reached through their parent, so only top-level modifiers get attached.
          const isNested = buildModifierNesting(state.modifiers).nestedIds.has(modifierId);
          const itemIdSet = new Set(state.items.map((i) => i.id));

          let itemModifiers = state.itemModifiers;
          let itemModifierConfigs = state.itemModifierConfigs;
          for (const itemId of new Set(itemIds)) {
            if (!itemIdSet.has(itemId)) continue;
            const mine = itemModifiers.filter((im) => im.itemId === itemId);
            if (!isNested && !mine.some((im) => im.modifierId === modifierId)) {
              const sortOrder = mine.reduce((m, im) => Math.max(m, im.sortOrder), -1) + 1;
              itemModifiers = [...itemModifiers, { itemId, modifierId, sortOrder }];
            }
            const current = getItemModifierConfig(itemModifierConfigs, itemId, modifierId);
            if (current?.presetId === presetId) continue; // already on it — keep customizations
            itemModifierConfigs = upsertItemModifierConfig(
              itemModifierConfigs, itemId, modifierId,
              (c) => ({ ...c, presetId, overrides: [] }),
            );
          }
          return { itemModifiers, itemModifierConfigs };
        }),

      // Helper - Get next ID
      getNextId: (entity) => {
        const state = get();
        return getMaxId(state[entity] as { id: number }[]) + 1;
      },
      
      // Menu Actions
      addMenu: (menu) =>
        set((state) => ({
          menus: [...state.menus, menu],
          isDataLoaded: true,
        })),
      updateMenu: (id, updates) => set((state) => ({
        menus: state.menus.map((m) => (m.id === id ? { ...m, ...updates } : m)),
      })),
      deleteMenu: (menuId) =>
        set((state) => {
          const parseMenuIds = (csv: string | undefined) =>
            csv?.split(',').map((x) => parseInt(x.trim(), 10)).filter((n) => !isNaN(n)) ?? [];

          const deletedCategoryIds: number[] = [];
          const categoriesResult: Category[] = [];

          for (const c of state.categories) {
            const ids = parseMenuIds(c.menuIds);
            if (!ids.includes(menuId)) {
              categoriesResult.push(c);
              continue;
            }
            const remaining = ids.filter((id) => id !== menuId);
            if (remaining.length === 0) {
              deletedCategoryIds.push(c.id);
            } else {
              categoriesResult.push({ ...c, menuIds: remaining.join(',') });
            }
          }

          const deletedSet = expandCategoryDescendants(deletedCategoryIds, state.categories);
          const categoriesFinal = categoriesResult.filter((c) => !deletedSet.has(c.id));

          const nextMenus = state.menus.filter((m) => m.id !== menuId);

          let selectedMenuId = state.selectedMenuId;
          if (selectedMenuId === menuId) {
            selectedMenuId = nextMenus.length > 0 ? nextMenus[0].id : null;
          }

          let selectedCategoryId = state.selectedCategoryId;
          if (selectedCategoryId != null && deletedSet.has(selectedCategoryId)) {
            selectedCategoryId = null;
          }

          return {
            menus: nextMenus,
            categories: categoriesFinal,
            categoryItems: state.categoryItems.filter((ci) => !deletedSet.has(ci.categoryId)),
            categoryModifierGroups: state.categoryModifierGroups.filter(
              (g) => !deletedSet.has(g.categoryId),
            ),
            categoryModifiers: state.categoryModifiers.filter(
              (cm) => !deletedSet.has(cm.categoryId),
            ),
            selectedMenuId,
            selectedCategoryId,
            selectedItemId: state.selectedItemId,
          };
        }),
      
      // Category Actions
      addCategory: (category) => set((state) => ({ 
        categories: [...state.categories, category],
      })),
      updateCategory: (id, updates) => set((state) => ({
        categories: state.categories.map((c) => (c.id === id ? { ...c, ...updates } : c)),
      })),
      deleteCategory: (id) => set((state) => ({
        categories: state.categories.filter((c) => c.id !== id),
        categoryItems: state.categoryItems.filter((ci) => ci.categoryId !== id),
        // Leaving these behind exports join rows pointing at a category that no
        // longer exists, which fails POS foreign-key validation.
        categoryModifiers: state.categoryModifiers.filter((cm) => cm.categoryId !== id),
        categoryModifierGroups: state.categoryModifierGroups.filter((cmg) => cmg.categoryId !== id),
      })),
      reorderCategories: (parentId, fromIndex, toIndex, menuId) =>
        set((state) => {
          if (state.isReadOnly) return {};
          // Siblings share the same parentCategoryId. Treat null/0/undefined as
          // "root" so the matcher lines up with how root categories are stored.
          // Root columns are also scoped to the current menu so indices match the
          // menu-filtered list the UI renders (a category belongs to a menu via menuIds).
          const isRoot = !parentId;
          const belongsToMenu = (c: Category) => {
            if (menuId == null) return true;
            const ids = c.menuIds?.split(',').map((s) => parseInt(s.trim(), 10)).filter((n) => !isNaN(n)) || [];
            return ids.includes(menuId);
          };
          const sameScope = (c: Category) =>
            (isRoot ? !c.parentCategoryId : c.parentCategoryId === parentId) && belongsToMenu(c);

          const siblings = state.categories
            .filter(sameScope)
            .sort((a, b) => a.sortOrder - b.sortOrder);
          const rest = state.categories.filter((c) => !sameScope(c));

          if (
            fromIndex < 0 || toIndex < 0 ||
            fromIndex >= siblings.length || toIndex >= siblings.length ||
            fromIndex === toIndex
          ) return {};

          const reordered = [...siblings];
          const [moved] = reordered.splice(fromIndex, 1);
          reordered.splice(toIndex, 0, moved);
          const updated = reordered.map((c, idx) => ({ ...c, sortOrder: idx }));

          return { categories: [...rest, ...updated] };
        }),

      // Item Actions
      addItem: (item) => set((state) => ({ 
        items: [...state.items, item],
      })),
      updateItem: (id, updates) => set((state) => ({
        items: state.items.map((i) => (i.id === id ? { ...i, ...updates } : i)),
      })),
      deleteItem: (id) => set((state) => ({
        items: state.items.filter((i) => i.id !== id),
        itemModifiers: state.itemModifiers.filter((im) => im.itemId !== id),
        categoryItems: state.categoryItems.filter((ci) => ci.itemId !== id),
        itemModifierConfigs: state.itemModifierConfigs.filter((c) => c.itemId !== id),
      })),
      duplicateItem: (itemId) => {
        const state = get();
        if (state.isReadOnly) return undefined;
        const source = state.items.find((i) => i.id === itemId);
        if (!source) return undefined;

        const newItemId = getMaxId(state.items) + 1;
        const copyName = `${source.itemName} (Copy)`;
        const newItem: Item = {
          ...source,
          id: newItemId,
          itemName: copyName,
          // Mirror the name into display fields only when they tracked the original name.
          posDisplayName:
            source.posDisplayName === source.itemName ? copyName : source.posDisplayName,
          kdsName: source.kdsName === source.itemName ? copyName : source.kdsName,
        };

        // Clone ItemModifier joins (keep modifierId + sortOrder, new itemId).
        const newItemModifiers: ItemModifier[] = state.itemModifiers
          .filter((im) => im.itemId === itemId)
          .map((im) => ({ ...im, itemId: newItemId }));

        // Clone CategoryItem joins (fresh id, same categories, new itemId).
        // Append the copy to the end of each category with a fresh sortOrder so it
        // doesn't collide with the source's sortOrder (must stay unique per group).
        let nextCatItemId = getMaxId(state.categoryItems) + 1;
        const newCategoryItems: CategoryItem[] = state.categoryItems
          .filter((ci) => ci.itemId === itemId)
          .map((ci) => {
            const maxSort = state.categoryItems
              .filter((x) => x.categoryId === ci.categoryId)
              .reduce((m, x) => Math.max(m, x.sortOrder), -1);
            return { ...ci, id: nextCatItemId++, itemId: newItemId, sortOrder: maxSort + 1 };
          });

        // Demo override layer: the copy starts with the source's presets/overrides.
        const newConfigs: ItemModifierConfig[] = state.itemModifierConfigs
          .filter((c) => c.itemId === itemId)
          .map((c) => ({ ...c, itemId: newItemId, overrides: c.overrides.map((o) => ({ ...o })) }));

        set((s) => ({
          items: [...s.items, newItem],
          itemModifiers: [...s.itemModifiers, ...newItemModifiers],
          categoryItems: [...s.categoryItems, ...newCategoryItems],
          itemModifierConfigs: [...s.itemModifierConfigs, ...newConfigs],
        }));
        return newItemId;
      },


      // Modifier Actions
      addModifier: (modifier) => set((state) => ({ 
        modifiers: [...state.modifiers, modifier],
      })),
      updateModifier: (id, updates) => set((state) => ({
        modifiers: state.modifiers.map((m) => (m.id === id ? { ...m, ...updates } : m)),
      })),
      deleteModifier: (id) =>
        set((state) => {
          const strip = (s: string | undefined) => stripModifierIdFromCommaList(s, id);
          const modifiers = state.modifiers
            .filter((m) => m.id !== id)
            .map((m) => {
              const modifierIds = strip(m.modifierIds);
              const parentModifierId = m.parentModifierId === id ? 0 : m.parentModifierId;
              return {
                ...m,
                modifierIds,
                parentModifierId,
                isNested: parentModifierId > 0 ? m.isNested : false,
                addNested: modifierIds.length > 0,
              };
            });
          return {
            modifiers,
            itemModifiers: state.itemModifiers.filter((im) => im.modifierId !== id),
            modifierModifierOptions: state.modifierModifierOptions.filter(
              (mmo) => mmo.modifierId !== id,
            ),
            itemModifierGroups: state.itemModifierGroups.filter((g) => g.modifierId !== id),
            categoryModifiers: state.categoryModifiers.filter((cm) => cm.modifierId !== id),
            modifierPresets: state.modifierPresets.filter((p) => p.modifierId !== id),
            itemModifierConfigs: state.itemModifierConfigs.filter((c) => c.modifierId !== id),
            modifierGroups: state.modifierGroups.map((mg) => ({
              ...mg,
              modifierIds: strip(mg.modifierIds),
            })),
            selectedModifierId:
              state.selectedModifierId === id ? null : state.selectedModifierId,
          };
        }),
      duplicateModifier: (modifierId) => {
        const state = get();
        if (state.isReadOnly) return;
        const source = state.modifiers.find((m) => m.id === modifierId);
        if (!source) return;

        const newModifierId = getMaxId(state.modifiers) + 1;
        const copyName = `${source.modifierName} (Copy)`;
        const newModifier: Modifier = {
          ...source,
          id: newModifierId,
          modifierName: copyName,
          posDisplayName:
            source.posDisplayName === source.modifierName ? copyName : source.posDisplayName,
          // The copy is its own top-level modifier, never a child of the source's parent.
          parentModifierId: 0,
          isNested: false,
          // modifierIds / addNested copied as-is: the copy SHARES nested children.
        };

        // Clone ModifierModifierOption joins (share the same ModifierOption rows).
        const newJoins: ModifierModifierOption[] = state.modifierModifierOptions
          .filter((mmo) => mmo.modifierId === modifierId)
          .map((mmo) => ({ ...mmo, modifierId: newModifierId }));

        set((s) => ({
          modifiers: [...s.modifiers, newModifier],
          modifierModifierOptions: [...s.modifierModifierOptions, ...newJoins],
        }));
      },


      // Modifier Option Actions
      addModifierOption: (option) => set((state) => ({ modifierOptions: [...state.modifierOptions, option] })),
      updateModifierOption: (id, updates) => set((state) => ({
        modifierOptions: state.modifierOptions.map((o) => (o.id === id ? { ...o, ...updates } : o)),
      })),
      deleteModifierOption: (id) => set((state) => ({
        modifierOptions: state.modifierOptions.filter((o) => o.id !== id),
        modifierModifierOptions: state.modifierModifierOptions.filter((mmo) => mmo.modifierOptionId !== id),
        modifierPresets: state.modifierPresets.map((p) => {
          const overrides = stripOptionFromOverrides(p.overrides, id);
          return overrides === p.overrides ? p : { ...p, overrides };
        }),
        itemModifierConfigs: normalizeConfigs(state.itemModifierConfigs.map((c) => {
          const overrides = stripOptionFromOverrides(c.overrides, id);
          return overrides === c.overrides ? c : { ...c, overrides };
        })),
      })),

      setOptionPriceEverywhere: (optionId, price) =>
        set((state) => {
          if (state.isReadOnly) return {};
          return {
            modifierModifierOptions: state.modifierModifierOptions.map((mmo) =>
              mmo.modifierOptionId === optionId ? { ...mmo, maxLimit: price } : mmo,
            ),
            // Keep the option row's own `price` in step — it's what the exporter
            // falls back to and what the POS ultimately reads.
            modifierOptions: state.modifierOptions.map((o) =>
              o.id === optionId ? { ...o, price } : o,
            ),
          };
        }),

      forkOptionPriceForItem: ({ itemId, modifierId, optionId, price }) => {
        const state = get();
        if (state.isReadOnly) return { modifierId, optionId };

        const scope = resolveOptionPriceScope({
          itemId, modifierId, optionId,
          items: state.items,
          categories: state.categories,
          categoryItems: state.categoryItems,
          categoryModifiers: state.categoryModifiers,
          itemModifiers: state.itemModifiers,
          modifierModifierOptions: state.modifierModifierOptions,
        });

        // Only library-facing names get the clone tag; every guest-facing name is
        // copied verbatim so the POS and the guest see no difference.
        const modifiers = [...state.modifiers];
        const modifierOptions = [...state.modifierOptions];
        let joins = [...state.modifierModifierOptions];
        let itemModifiers = state.itemModifiers;

        let nextModifierId = modifierId;
        let nextOptionId = optionId;

        // 1. Fork the modifier when other items ride on the same one. Options and
        //    nested children stay shared — only this option's price diverges.
        if (scope.otherItemIds.length > 0) {
          const source = state.modifiers.find((m) => m.id === modifierId);
          if (source) {
            nextModifierId = getMaxId(modifiers) + 1;
            modifiers.push({
              ...source,
              id: nextModifierId,
              modifierName: buildForkName(source.modifierName, source.id),
              posDisplayName: source.posDisplayName || source.modifierName,
            });
            joins = [
              ...joins,
              ...joins
                .filter((j) => j.modifierId === modifierId)
                .map((j) => ({ ...j, modifierId: nextModifierId })),
            ];
            // Re-point this item's own attachment, keeping its sortOrder.
            itemModifiers = itemModifiers.map((im) =>
              im.itemId === itemId && im.modifierId === modifierId
                ? { ...im, modifierId: nextModifierId }
                : im,
            );
          }
        }

        // 2. Fork the option row when more than one modifier references it — after
        //    step 1 the clone counts, so a forked modifier always lands here.
        const priced = priceOptionForModifier({
          modifierId: nextModifierId, optionId, price, modifierOptions, joins,
        });
        nextOptionId = priced.optionId;
        joins = priced.joins;

        set({
          modifiers,
          modifierOptions: priced.modifierOptions,
          modifierModifierOptions: joins,
          itemModifiers,
        });
        return { modifierId: nextModifierId, optionId: nextOptionId };
      },

      forkOptionPriceForModifier: ({ modifierId, optionId, price }) => {
        const state = get();
        if (state.isReadOnly) return optionId;

        const priced = priceOptionForModifier({
          modifierId, optionId, price,
          modifierOptions: state.modifierOptions,
          joins: state.modifierModifierOptions,
        });

        set({
          modifierOptions: priced.modifierOptions,
          modifierModifierOptions: priced.joins,
        });
        return priced.optionId;
      },

      // Join Table Actions - Item Modifiers
      addItemModifier: (itemModifier) => set((state) => ({ 
        itemModifiers: [...state.itemModifiers, itemModifier] 
      })),
      removeItemModifier: (modifierId, itemId) => set((state) => {
        const itemModifiers = state.itemModifiers.filter(
          (im) => !(im.modifierId === modifierId && im.itemId === itemId)
        );
        // Demo override layer: drop configs for this modifier and the children
        // reached through it — unless another attached modifier still reaches them.
        const stillReachable = new Set<number>();
        for (const im of itemModifiers) {
          if (im.itemId !== itemId) continue;
          stillReachable.add(im.modifierId);
          getModifierDescendantIds(state.modifiers, im.modifierId).forEach((id) => stillReachable.add(id));
        }
        const dropped = new Set([modifierId, ...getModifierDescendantIds(state.modifiers, modifierId)]);
        return {
          itemModifiers,
          itemModifierConfigs: state.itemModifierConfigs.filter(
            (c) => !(c.itemId === itemId && dropped.has(c.modifierId) && !stillReachable.has(c.modifierId)),
          ),
        };
      }),
      reorderItemModifiers: (itemId, fromModifierId, toModifierId) =>
        set((state) => {
          if (state.isReadOnly) return {};
          const rest = state.itemModifiers.filter((im) => im.itemId !== itemId);
          const ordered = state.itemModifiers
            .filter((im) => im.itemId === itemId)
            .sort((a, b) => a.sortOrder - b.sortOrder);

          const fromIdx = ordered.findIndex((im) => im.modifierId === fromModifierId);
          const toIdx = ordered.findIndex((im) => im.modifierId === toModifierId);

          if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return {};

          const reordered = [...ordered];
          const [moved] = reordered.splice(fromIdx, 1);
          reordered.splice(toIdx, 0, moved);
          const updated = reordered.map((im, idx) => ({ ...im, sortOrder: idx }));

          return { itemModifiers: [...rest, ...updated] };
        }),

      setItemModifierOrder: (itemId, orderedModifierIds) =>
        set((state) => {
          const rest = state.itemModifiers.filter((im) => im.itemId !== itemId);
          const mine = state.itemModifiers.filter((im) => im.itemId === itemId);
          const rank = new Map(orderedModifierIds.map((id, idx) => [id, idx]));
          const updated = mine
            .slice()
            .sort(
              (a, b) =>
                (rank.get(a.modifierId) ?? Number.MAX_SAFE_INTEGER) -
                (rank.get(b.modifierId) ?? Number.MAX_SAFE_INTEGER)
            )
            .map((im, idx) => ({ ...im, sortOrder: idx }));
          return { itemModifiers: [...rest, ...updated] };
        }),

      // Join Table Actions - Modifier Modifier Options
      addModifierModifierOption: (mmo) => set((state) => ({ 
        modifierModifierOptions: [...state.modifierModifierOptions, mmo] 
      })),
      updateModifierModifierOption: (modifierId, optionId, updates) => set((state) => ({
        modifierModifierOptions: state.modifierModifierOptions.map((mmo) => 
          (mmo.modifierId === modifierId && mmo.modifierOptionId === optionId) 
            ? { ...mmo, ...updates } 
            : mmo
        ),
      })),
      removeModifierModifierOption: (modifierId, optionId) => set((state) => ({
        modifierModifierOptions: state.modifierModifierOptions.filter(
          (mmo) => !(mmo.modifierId === modifierId && mmo.modifierOptionId === optionId)
        ),
        modifierPresets: state.modifierPresets.map((p) => {
          if (p.modifierId !== modifierId) return p;
          const overrides = stripOptionFromOverrides(p.overrides, optionId);
          return overrides === p.overrides ? p : { ...p, overrides };
        }),
        itemModifierConfigs: normalizeConfigs(state.itemModifierConfigs.map((c) => {
          if (c.modifierId !== modifierId) return c;
          const overrides = stripOptionFromOverrides(c.overrides, optionId);
          return overrides === c.overrides ? c : { ...c, overrides };
        })),
      })),
      reorderModifierOptions: (modifierId, fromIndex, toIndex) =>
        set((state) => {
          if (state.isReadOnly) return {};
          const rest = state.modifierModifierOptions.filter(
            (mmo) => mmo.modifierId !== modifierId
          );
          const ordered = state.modifierModifierOptions
            .filter((mmo) => mmo.modifierId === modifierId)
            .sort((a, b) => a.sortOrder - b.sortOrder);

          if (
            fromIndex < 0 || toIndex < 0 ||
            fromIndex >= ordered.length || toIndex >= ordered.length ||
            fromIndex === toIndex
          ) return {};

          const reordered = [...ordered];
          const [moved] = reordered.splice(fromIndex, 1);
          reordered.splice(toIndex, 0, moved);
          const updated = reordered.map((mmo, idx) => ({ ...mmo, sortOrder: idx }));

          return { modifierModifierOptions: [...rest, ...updated] };
        }),
      setModifierOptionOrder: (modifierId, orderedOptionIds) =>
        set((state) => {
          if (state.isReadOnly) return {};
          const rest = state.modifierModifierOptions.filter((mmo) => mmo.modifierId !== modifierId);
          const mine = state.modifierModifierOptions.filter((mmo) => mmo.modifierId === modifierId);
          const rank = new Map(orderedOptionIds.map((id, idx) => [id, idx]));
          const updated = mine
            .slice()
            .sort(
              (a, b) =>
                (rank.get(a.modifierOptionId) ?? Number.MAX_SAFE_INTEGER) -
                (rank.get(b.modifierOptionId) ?? Number.MAX_SAFE_INTEGER)
            )
            .map((mmo, idx) => ({ ...mmo, sortOrder: idx }));
          return { modifierModifierOptions: [...rest, ...updated] };
        }),
      
      // Category Items Actions
      addCategoryItem: (categoryItem) => set((state) => ({ 
        categoryItems: [...state.categoryItems, categoryItem] 
      })),
      removeCategoryItem: (categoryId, itemId) => set((state) => ({
        categoryItems: state.categoryItems.filter((ci) =>
          !(ci.categoryId === categoryId && ci.itemId === itemId)
        ),
      })),
      reorderCategoryItems: (categoryId, fromIndex, toIndex) =>
        set((state) => {
          if (state.isReadOnly) return {};
          const rest = state.categoryItems.filter((ci) => ci.categoryId !== categoryId);
          const ordered = state.categoryItems
            .filter((ci) => ci.categoryId === categoryId)
            .sort((a, b) => a.sortOrder - b.sortOrder);

          if (
            fromIndex < 0 || toIndex < 0 ||
            fromIndex >= ordered.length || toIndex >= ordered.length ||
            fromIndex === toIndex
          ) return {};

          const reordered = [...ordered];
          const [moved] = reordered.splice(fromIndex, 1);
          reordered.splice(toIndex, 0, moved);
          const updated = reordered.map((ci, idx) => ({ ...ci, sortOrder: idx }));

          return { categoryItems: [...rest, ...updated] };
        }),

      // Category Modifier Actions
      addCategoryModifier: (categoryId, modifierId) => set((state) => {
        if (state.isReadOnly) return {};
        const exists = state.categoryModifiers.some(
          (cm) => cm.categoryId === categoryId && cm.modifierId === modifierId
        );
        if (exists) return {};
        const maxOrder = state.categoryModifiers
          .filter((cm) => cm.categoryId === categoryId)
          .reduce((m, cm) => Math.max(m, cm.sortOrder), -1);
        return {
          categoryModifiers: [
            ...state.categoryModifiers,
            { categoryId, modifierId, sortOrder: maxOrder + 1 },
          ],
        };
      }),
      removeCategoryModifier: (categoryId, modifierId) => set((state) => {
        if (state.isReadOnly) return {};
        return {
          categoryModifiers: state.categoryModifiers.filter(
            (cm) => !(cm.categoryId === categoryId && cm.modifierId === modifierId)
          ),
        };
      }),
      applyCategoryModifiersToOptInItems: (categoryId) => set((state) => {
        if (state.isReadOnly) return {};
        const catMods = state.categoryModifiers.filter((cm) => cm.categoryId === categoryId);
        if (catMods.length === 0) return {};
        const itemIdsInCategory = state.categoryItems
          .filter((ci) => ci.categoryId === categoryId)
          .map((ci) => ci.itemId);
        const optInItemIds = itemIdsInCategory.filter((itemId) => {
          const item = state.items.find((i) => i.id === itemId);
          return item?.inheritModifiersFromCategory === true;
        });
        const newLinks: typeof state.itemModifiers = [];
        for (const itemId of optInItemIds) {
          const existingMods = new Set(
            state.itemModifiers.filter((im) => im.itemId === itemId).map((im) => im.modifierId)
          );
          const maxOrder = state.itemModifiers
            .filter((im) => im.itemId === itemId)
            .reduce((m, im) => Math.max(m, im.sortOrder), -1);
          let order = maxOrder;
          for (const cm of catMods) {
            if (!existingMods.has(cm.modifierId)) {
              order += 1;
              newLinks.push({ itemId, modifierId: cm.modifierId, sortOrder: order });
            }
          }
        }
        if (newLinks.length === 0) return {};
        // Same invariant as the force-apply action: once a category's modifiers are
        // materialised onto an item, that item is no longer inheriting them.
        const linkedItemIds = new Set(newLinks.map((l) => l.itemId));
        return {
          items: state.items.map((item) =>
            linkedItemIds.has(item.id)
              ? { ...item, inheritModifiersFromCategory: false }
              : item,
          ),
          itemModifiers: [...state.itemModifiers, ...newLinks],
        };
      }),
      applyCategoryModifiersToAllItems: (categoryId) => set((state) => {
        if (state.isReadOnly) return {};
        const catMods = state.categoryModifiers.filter((cm) => cm.categoryId === categoryId);
        if (catMods.length === 0) return {};
        const itemIdsInCategory = state.categoryItems
          .filter((ci) => ci.categoryId === categoryId)
          .map((ci) => ci.itemId);
        const newLinks: typeof state.itemModifiers = [];
        // Materialising explicit ItemModifier rows while the item stays flagged as
        // inheriting double-applies the modifier downstream — the POS gets it once
        // from Item Modifiers and again by expanding Category Modifiers. An item is
        // either explicit or inheriting, never both.
        const updatedItems = state.items.map((item) => {
          if (itemIdsInCategory.includes(item.id)) {
            return { ...item, inheritModifiersFromCategory: false };
          }
          return item;
        });
        for (const itemId of itemIdsInCategory) {
          const existingMods = new Set(
            state.itemModifiers.filter((im) => im.itemId === itemId).map((im) => im.modifierId)
          );
          const maxOrder = state.itemModifiers
            .filter((im) => im.itemId === itemId)
            .reduce((m, im) => Math.max(m, im.sortOrder), -1);
          let order = maxOrder;
          for (const cm of catMods) {
            if (!existingMods.has(cm.modifierId)) {
              order += 1;
              newLinks.push({ itemId, modifierId: cm.modifierId, sortOrder: order });
            }
          }
        }
        return {
          items: updatedItems,
          itemModifiers: [...state.itemModifiers, ...newLinks],
        };
      }),

      // Modifier Group CRUD
      addModifierGroup: (group) => set((state) => ({
        modifierGroups: [...state.modifierGroups, group],
      })),
      updateModifierGroup: (id, updates) => set((state) => ({
        modifierGroups: state.modifierGroups.map((mg) => (mg.id === id ? { ...mg, ...updates } : mg)),
      })),
      deleteModifierGroup: (id) => set((state) => ({
        modifierGroups: state.modifierGroups.filter((mg) => mg.id !== id),
        categoryModifierGroups: state.categoryModifierGroups.filter((cmg) => cmg.modifierGroupId !== id),
      })),

      // Category Modifier Group Actions
      addCategoryModifierGroup: (categoryId, groupId) => set((state) => {
        if (state.isReadOnly) return {};
        const exists = state.categoryModifierGroups.some(
          (cmg) => cmg.categoryId === categoryId && cmg.modifierGroupId === groupId
        );
        if (exists) return {};
        const maxOrder = state.categoryModifierGroups
          .filter((cmg) => cmg.categoryId === categoryId)
          .reduce((m, cmg) => Math.max(m, cmg.sortOrder), -1);
        return {
          categoryModifierGroups: [
            ...state.categoryModifierGroups,
            { categoryId, modifierGroupId: groupId, sortOrder: maxOrder + 1 },
          ],
        };
      }),
      removeCategoryModifierGroup: (categoryId, groupId) => set((state) => {
        if (state.isReadOnly) return {};
        return {
          categoryModifierGroups: state.categoryModifierGroups.filter(
            (cmg) => !(cmg.categoryId === categoryId && cmg.modifierGroupId === groupId)
          ),
        };
      }),

      // Allergen Actions
      addAllergen: (allergen) => set((state) => ({ allergens: [...state.allergens, allergen] })),
      updateAllergen: (id, updates) => set((state) => ({
        allergens: state.allergens.map((a) => (a.id === id ? { ...a, ...updates } : a)),
      })),
      deleteAllergen: (id) => set((state) => {
        const idStr = String(id);
        const stripId = (csv: string | undefined) =>
          csv ? csv.split(',').map((s) => s.trim()).filter((s) => s !== idStr).join(',') : csv;
        return {
          allergens: state.allergens.filter((a) => a.id !== id),
          items: state.items.map((item) => ({
            ...item,
            allergenIds: stripId(item.allergenIds),
          })),
          categories: state.categories.map((c) => ({
            ...c,
            allergenIds: stripId(c.allergenIds),
          })),
        };
      }),

      // Tag Actions
      addTag: (tag) => set((state) => ({ tags: [...state.tags, tag] })),
      updateTag: (id, updates) => set((state) => ({
        tags: state.tags.map((t) => (t.id === id ? { ...t, ...updates } : t)),
      })),
      deleteTag: (id) => set((state) => {
        if (state.tags.find((t) => t.id === id)?.isSystem) return state;
        const idStr = String(id);
        return {
          tags: state.tags.filter((t) => t.id !== id),
          items: state.items.map((item) => ({
            ...item,
            tagIds: item.tagIds
              ? item.tagIds.split(',').map((s) => s.trim()).filter((s) => s !== idStr).join(',')
              : item.tagIds,
          })),
          categories: state.categories.map((cat) => ({
            ...cat,
            tagIds: cat.tagIds
              ? cat.tagIds.split(',').map((s) => s.trim()).filter((s) => s !== idStr).join(',')
              : cat.tagIds,
          })),
        };
      }),

      // Sales Category Actions
      addSalesCategory: (name) => {
        const trimmed = name.trim();
        const existing = get().salesCategories.find(
          (c) => c.name.toLowerCase() === trimmed.toLowerCase(),
        );
        if (existing) return existing.id;
        const id = nextSaleCategoryId(get().salesCategories);
        set((state) => ({
          salesCategories: [...state.salesCategories, { id, name: trimmed, isDefault: false }],
        }));
        return id;
      },
      updateSalesCategory: (id, updates) => set((state) => {
        const next = state.salesCategories.map((c) =>
          c.id === id && !c.isDefault ? { ...c, ...updates } : c,
        );
        const renamed = next.find((c) => c.id === id);
        return {
          salesCategories: next,
          // The Item sheet carries the name too — keep assigned items in sync.
          items: renamed
            ? state.items.map((i) => (i.saleCategoryId === id ? { ...i, saleCategory: renamed.name } : i))
            : state.items,
        };
      }),
      deleteSalesCategory: (id) => set((state) => {
        const target = state.salesCategories.find((c) => c.id === id);
        if (!target || target.isDefault) return {};
        return {
          salesCategories: state.salesCategories.filter((c) => c.id !== id),
          // Assigned items fall back to the default rather than dangling.
          items: state.items.map((i) =>
            i.saleCategoryId === id
              ? { ...i, saleCategoryId: DEFAULT_SALE_CATEGORY_ID, saleCategory: DEFAULT_SALE_CATEGORY }
              : i,
          ),
        };
      }),

      // Custom Tax Actions
      addCustomTax: (tax) => set((state) => ({ customTaxes: [...state.customTaxes, tax] })),
      updateCustomTax: (id, updates) => set((state) => ({
        customTaxes: state.customTaxes.map((t) => (t.id === id ? { ...t, ...updates } : t)),
      })),
      deleteCustomTax: (id) => set((state) => ({
        customTaxes: state.customTaxes.filter((t) => t.id !== id),
        items: state.items.map((item) =>
          item.customTaxId === id ? { ...item, customTaxId: undefined } : item,
        ),
      })),

      // Station Actions
      addStation: () => {
        const state = get();
        const id = getNextStationId(state.stations);
        set((s) => ({
          stations: [...s.stations, { id }].sort((a, b) => a.id - b.id),
        }));
        return id;
      },

      renumberStation: (oldId, newId) => {
        const state = get();
        if (newId <= 0 || state.stations.some((s) => s.id === newId)) return false;
        set((s) => ({
          stations: s.stations
            .map((st) => (st.id === oldId ? { id: newId } : st))
            .sort((a, b) => a.id - b.id),
          items: s.items.map((item) => {
            const ids = item.stationIds
              ? item.stationIds
                  .split(',')
                  .map((p) => parseInt(p.trim(), 10))
                  .filter((n) => !isNaN(n) && n > 0)
                  .map((n) => (n === oldId ? newId : n))
              : [];
            return { ...item, stationIds: serializeStationIdsCsv(ids) };
          }),
        }));
        return true;
      },

      relabelStation: (id, label) => set((state) => ({
        stations: state.stations.map((s) => (s.id === id ? { ...s, label: label.trim() || undefined } : s)),
      })),

      deleteStation: (id) => set((state) => ({
        stations: state.stations.filter((s) => s.id !== id),
        items: state.items.map((item) => {
          const remaining = parseStationIdsCsv(item.stationIds).filter((n) => n !== id);
          return { ...item, stationIds: serializeStationIdsCsv(remaining) };
        }),
      })),

      assignItemToStation: (itemId, stationId) => set((state) => ({
        items: state.items.map((item) => {
          if (item.id !== itemId) return item;
          const existing = parseStationIdsCsv(item.stationIds);
          if (existing.includes(stationId)) return item;
          return { ...item, stationIds: serializeStationIdsCsv([...existing, stationId]) };
        }),
      })),

      unassignItemFromStation: (itemId, stationId) => set((state) => ({
        items: state.items.map((item) => {
          if (item.id !== itemId) return item;
          const remaining = parseStationIdsCsv(item.stationIds).filter((n) => n !== stationId);
          return { ...item, stationIds: serializeStationIdsCsv(remaining) };
        }),
      })),

      applyAiPatches: (patches, newStations) => set((state) => {
        if (state.isReadOnly) return {};
        let items = [...state.items];
        let categories = [...state.categories];
        let stations = [...state.stations];

        const resolveOrCreateStation = (nameOrId: string): number => {
          const parsed = parseInt(nameOrId, 10);
          if (!isNaN(parsed) && parsed > 0) {
            if (!stations.find((s) => s.id === parsed)) {
              stations = [...stations, { id: parsed }].sort((a, b) => a.id - b.id);
            }
            return parsed;
          }
          const id = getNextStationId(stations);
          stations = [...stations, { id }].sort((a, b) => a.id - b.id);
          return id;
        };

        // Pre-register new stations the AI proposed
        for (const s of newStations) {
          const trimmed = s.trim();
          if (trimmed) resolveOrCreateStation(trimmed);
        }

        for (const patch of patches) {
          switch (patch.kind) {
            case 'item_rename':
              items = items.map((i) =>
                i.id === patch.entityId ? { ...i, posDisplayName: patch.to } : i,
              );
              break;
            case 'item_station': {
              const stationId = resolveOrCreateStation(patch.to.trim());
              items = items.map((i) =>
                i.id === patch.entityId
                  ? { ...i, stationIds: serializeStationIdsCsv([stationId]) }
                  : i,
              );
              break;
            }
            case 'item_description':
              items = items.map((i) =>
                i.id === patch.entityId ? { ...i, itemDescription: patch.to } : i,
              );
              break;
            case 'category_rename':
              categories = categories.map((c) =>
                c.id === patch.entityId ? { ...c, posDisplayName: patch.to } : c,
              );
              break;
          }
        }

        return { items, categories, stations };
      }),

      setTaxRate: (rate) => set({ taxRate: rate }),

      bulkUpdateItems: (ids, transform) => set((state) => {
        const idSet = new Set(ids);
        return {
          items: state.items.map((item) =>
            idSet.has(item.id) ? { ...item, ...transform(item) } : item,
          ),
        };
      }),

      bulkUpdateMenus: (ids, transform) => set((state) => {
        const idSet = new Set(ids);
        return {
          menus: state.menus.map((menu) =>
            idSet.has(menu.id) ? { ...menu, ...transform(menu) } : menu,
          ),
        };
      }),

      bulkUpdateCategories: (ids, transform) => set((state) => {
        const idSet = new Set(ids);
        return {
          categories: state.categories.map((cat) =>
            idSet.has(cat.id) ? { ...cat, ...transform(cat) } : cat,
          ),
        };
      }),

      bulkUpdateModifiers: (ids, transform) => {
        const state = get();
        const idSet = new Set(ids);
        const updated = state.modifiers.map((mod) =>
          idSet.has(mod.id) ? { ...mod, ...transform(mod) } : mod,
        );
        // Normalize only the edited modifiers; leave the rest as they are.
        const selection = normalizeModifierSelections(updated, state.modifierModifierOptions);
        const modifiers = updated.map((mod, i) => (idSet.has(mod.id) ? selection.modifiers[i] : mod));
        const touchedJoins = state.modifierModifierOptions.map((mmo, i) =>
          idSet.has(mmo.modifierId) ? selection.modifierModifierOptions[i] : mmo,
        );
        set({ modifiers, modifierModifierOptions: touchedJoins });
        return selection.report.filter((r) => idSet.has(r.modifierId));
      },

      bulkUpdateModifierOptions: (ids, transform) => set((state) => {
        const idSet = new Set(ids);
        return {
          modifierOptions: state.modifierOptions.map((opt) =>
            idSet.has(opt.id) ? { ...opt, ...transform(opt) } : opt,
          ),
        };
      }),

      bulkUpdateOptionJoins: (pairKeys, transform) => set((state) => {
        const pairSet = new Set(pairKeys);
        return {
          modifierModifierOptions: state.modifierModifierOptions.map((mmo) =>
            pairSet.has(`${mmo.modifierId}:${mmo.modifierOptionId}`)
              ? { ...mmo, ...transform(mmo) }
              : mmo,
          ),
        };
      }),

      bulkAddModifiersToItems: (itemIds, modifierIds) => set((state) => {
        const newLinks: ItemModifier[] = [];
        for (const itemId of itemIds) {
          const existing = new Set(
            state.itemModifiers.filter((im) => im.itemId === itemId).map((im) => im.modifierId),
          );
          let order = state.itemModifiers
            .filter((im) => im.itemId === itemId)
            .reduce((m, im) => Math.max(m, im.sortOrder), -1);
          for (const modifierId of modifierIds) {
            if (existing.has(modifierId)) continue;
            order += 1;
            newLinks.push({ itemId, modifierId, sortOrder: order });
          }
        }
        if (newLinks.length === 0) return {};
        return { itemModifiers: [...state.itemModifiers, ...newLinks] };
      }),

      bulkRemoveModifiersFromItems: (itemIds, modifierIds) => set((state) => {
        const itemSet = new Set(itemIds);
        const modSet = new Set(modifierIds);
        return {
          itemModifiers: state.itemModifiers.filter(
            (im) => !(itemSet.has(im.itemId) && modSet.has(im.modifierId)),
          ),
        };
      }),

      bulkAddOptionsToModifiers: (modifierIds, optionIds) => set((state) => {
        const newLinks: ModifierModifierOption[] = [];
        for (const modifierId of modifierIds) {
          const existing = new Set(
            state.modifierModifierOptions
              .filter((mmo) => mmo.modifierId === modifierId)
              .map((mmo) => mmo.modifierOptionId),
          );
          let order = state.modifierModifierOptions
            .filter((mmo) => mmo.modifierId === modifierId)
            .reduce((m, mmo) => Math.max(m, mmo.sortOrder), -1);
          for (const optionId of optionIds) {
            if (existing.has(optionId)) continue;
            const option = state.modifierOptions.find((o) => o.id === optionId);
            if (!option) continue;
            order += 1;
            newLinks.push({
              modifierId,
              modifierOptionId: optionId,
              isDefaultSelected: false,
              maxLimit: option.price ?? 0,
              optionDisplayName: option.optionName,
              sortOrder: order,
              maxQtyPerOption: 1,
            });
          }
        }
        if (newLinks.length === 0) return {};
        return { modifierModifierOptions: [...state.modifierModifierOptions, ...newLinks] };
      }),

      bulkRemoveOptionsFromModifiers: (modifierIds, optionIds) => set((state) => {
        const modSet = new Set(modifierIds);
        const optSet = new Set(optionIds);
        return {
          modifierModifierOptions: state.modifierModifierOptions.filter(
            (mmo) => !(modSet.has(mmo.modifierId) && optSet.has(mmo.modifierOptionId)),
          ),
        };
      }),

      bulkSetItemsForStation: (stationId, itemIds) => set((state) => {
        const idSet = new Set(itemIds);
        const items = state.items.map((item) => {
          const current = parseStationIdsCsv(item.stationIds);
          const has = current.includes(stationId);
          const shouldHave = idSet.has(item.id);
          if (has === shouldHave) return item;
          const updated = shouldHave
            ? [...current, stationId]
            : current.filter((n) => n !== stationId);
          return { ...item, stationIds: serializeStationIdsCsv(updated) };
        });
        return { items };
      }),

    }),
    {
      name: 'menu-manager-storage',
      version: STORE_VERSION,
      // Tab-scoped cache: two windows editing different workspaces no longer
      // clobber each other (sessionStorage is per-tab). Supabase is the source
      // of truth; this only smooths in-tab refreshes.
      storage: createJSONStorage(() => sessionStorage),
      migrate: runMigrations,
    }
  )
);
