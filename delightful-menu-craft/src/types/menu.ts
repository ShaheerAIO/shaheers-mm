// =============================================================================
// Excel Schema Types - These match the Excel file structure exactly
// =============================================================================

// Sheet 1: Menu
export interface Menu {
  id: number;
  menuName: string;
  posDisplayName: string;
  posButtonColor: string;
  picture: string;
  sortOrder: number;
  // Channel visibility
  visibilityPos: boolean;
  visibilityKiosk: boolean;
  visibilityMenuBoard: boolean;
  visibilityNugget: boolean;
  visibilityCatering: boolean;
  visibilityQr: boolean;
  visibilityWebsite: boolean;
  visibilityOnline: boolean;
  visibilityMobileApp: boolean;
  visibilityDoordash: boolean;
  // Scheduling — JSON-encoded DayScheduleMap
  daySchedules: string;
  // Per-group scheduling — JSON-encoded ChannelGroupSchedules (On-Prem / Off-Prem)
  daySchedulesByGroup?: string;
}

// Sheet 2: Category
export interface Category {
  id: number;
  categoryName: string;
  posDisplayName: string;
  kdsDisplayName: string;
  color: string;
  image: string;
  kioskImage: string;
  parentCategoryId: number | null;
  tagIds: string; // comma-separated IDs
  allergenIds?: string; // comma-separated IDs — cascade to items that inherit
  menuIds: string; // comma-separated IDs
  sortOrder: number;
  // Channel visibility (same model as Item)
  visibilityPos: boolean;
  visibilityKiosk: boolean;
  visibilityMenuBoard: boolean;
  visibilityNugget: boolean;
  visibilityCatering: boolean;
  visibilityQr: boolean;
  visibilityWebsite: boolean;
  visibilityOnline: boolean;
  visibilityMobileApp: boolean;
  visibilityDoordash: boolean;
  // Scheduling — JSON-encoded DayScheduleMap (same format as Item)
  daySchedules: string;
  daySchedulesByGroup?: string;
}

// Sheet 3: Item
export interface Item {
  id: number;
  itemName: string;
  posDisplayName: string;
  kdsName: string;
  itemDescription: string;
  itemPicture: string;
  onlineImage: string;
  landscapeImage: string;
  thirdPartyImage: string;
  kioskItemImage: string;
  itemPrice: number;
  taxLinkedWithParentSetting: boolean;
  calculatePricesWithTaxIncluded: boolean;
  salesTax: boolean;
  customTaxId?: number; // overrides the standard rate; undefined = standard rate (when salesTax)
  takeoutException: boolean;
  stockStatus: string; // 'inStock', 'outOfStock', etc.
  stockValue: number;
  orderQuantityLimit: boolean;
  minLimit: number;
  maxLimit: number;
  noMaxLimit: boolean;
  stationIds: string; // comma-separated IDs
  // null = never configured → exported as a blank cell. 0 means an explicitly
  // entered zero, which the POS treats as a real value.
  preparationTime: number | null;
  calories: number | null;
  tagIds: string; // comma-separated IDs
  inheritTagsFromCategory: boolean;
  saleCategory: string;
  // Foreign key into the Sales Category catalog. The `saleCategory` name above is
  // kept in sync with it (both columns ship in the Item sheet).
  saleCategoryId?: number;
  allergenIds: string; // comma-separated IDs
  inheritAllergensFromCategory?: boolean; // when true, category-level allergens cascade to this item (default true)
  inheritModifiersFromCategory: boolean;
  addonIds: string; // comma-separated IDs
  isSpecialRequest: boolean;
  // Third-party (3PO) delivery prices — exported to POS as doordashPrice/uberEatsPrice/grubHubPrice
  doordashPrice: number;
  uberEatsPrice: number;
  grubHubPrice: number;
  // Per-platform 3PO pricing (inherit toggle + Pickup/Delivery). JSON-encoded
  // ThreePoPricing (see lib/threePoPricing.ts). Round-trips via the Item 3PO sheet.
  threePoPricing?: string;
  // Visibility channels
  visibilityPos: boolean;
  visibilityKiosk: boolean;
  visibilityMenuBoard: boolean;
  visibilityNugget: boolean;
  visibilityCatering: boolean;
  visibilityQr: boolean;       // QR code ordering
  visibilityWebsite: boolean;  // Web ordering
  visibilityOnline: boolean;   // Online ordering channel (distinct from Website)
  visibilityMobileApp: boolean;// First-party mobile app
  visibilityDoordash: boolean; // DoorDash / 3rd-party delivery
  // When true, channels + schedule are inherited from the item's category
  // (resolved on export). Undefined/false = the item's own visibility applies.
  inheritVisibilityFromCategory?: boolean;
  // Scheduling — JSON-encoded DayScheduleMap (see visibility.ts)
  // Each day key present = day enabled; start/end = "" means no time restriction.
  daySchedules: string;
  daySchedulesByGroup?: string;
}

// Sheet 4: Item Modifiers (join table)
export interface ItemModifier {
  itemId: number;
  modifierId: number;
  sortOrder: number;
}

// Sheet 5: Category ModifierGroups (join table)
export interface CategoryModifierGroup {
  modifierGroupId: number;
  categoryId: number;
  sortOrder: number;
}

// Sheet 6: Category Modifiers (join table)
export interface CategoryModifier {
  modifierId: number;
  categoryId: number;
  sortOrder: number;
}

// Sheet 7: Category Items (join table)
export interface CategoryItem {
  id: number;
  categoryId: number;
  itemId: number;
  sortOrder: number;
}

// Sheet 8: Item Modifier Group (join table)
export interface ItemModifierGroup {
  modifierId: number;
  groupName: string;
  sortOrder: number;
}

// Sheet 9: Modifier Group
export interface ModifierGroup {
  id: number;
  groupName: string;
  posDisplayName: string;
  onPrem: boolean;
  offPrem: boolean;
  modifierIds: string; // comma-separated IDs
  modifierName: string;
}

// Sheet 10: Modifier
export interface Modifier {
  id: number;
  modifierName: string;
  posDisplayName: string;
  isNested: boolean;
  addNested: boolean;
  modifierOptionPriceType: string; // 'NoCharge', etc.
  isOptional: string; // 'Select any', etc.
  canGuestSelectMoreModifiers: boolean;
  multiSelect: boolean;
  limitIndividualModifierSelection: boolean;
  minSelector: number;
  maxSelector: number;
  noMaxSelection: boolean;
  prefix: string;
  pizzaSelection: boolean;
  price: number;
  parentModifierId: number;
  offPrem: boolean;   // legacy — kept for Excel backward-compat
  modifierIds: string; // comma-separated IDs for nested modifiers
  isSizeModifier: boolean;
  onPrem: boolean;    // legacy — kept for Excel backward-compat
  // Channel visibility (same model as Item)
  visibilityPos: boolean;
  visibilityKiosk: boolean;
  visibilityMenuBoard: boolean;
  visibilityNugget: boolean;
  visibilityCatering: boolean;
  visibilityQr: boolean;
  visibilityWebsite: boolean;
  visibilityOnline: boolean;
  visibilityMobileApp: boolean;
  visibilityDoordash: boolean;
  modType?: string; // 'Optional' | 'Required' | 'Push Optional'
}

// Sheet 11: Modifier Option
export interface ModifierOption {
  id: number;
  optionName: string;
  posDisplayName: string;
  parentModifierId: number;
  isStockAvailable: boolean;
  isSizeModifier: boolean;
  /** Option surcharge — POS keeps this on the option row (`price`); the app's UI
   *  edits it via the join's `maxLimit`. Bridged on import/export. */
  price?: number;
  // Per-platform 3PO pricing (inherit toggle + Pickup/Delivery). JSON-encoded
  // ThreePoPricing (see lib/threePoPricing.ts). Round-trips via the
  // "Modifier Option 3PO" sheet.
  threePoPricing?: string;
  // Channel visibility
  visibilityPos: boolean;
  visibilityKiosk: boolean;
  visibilityMenuBoard: boolean;
  visibilityNugget: boolean;
  visibilityCatering: boolean;
  visibilityQr: boolean;
  visibilityWebsite: boolean;
  visibilityOnline: boolean;
  visibilityMobileApp: boolean;
  visibilityDoordash: boolean;
}

// Sheet 12: Modifier ModifierOptions (join table - links modifiers to their options)
export interface ModifierModifierOption {
  modifierId: number;
  modifierOptionId: number;
  isDefaultSelected: boolean;
  maxLimit: number; // option price/surcharge field
  optionDisplayName: string;
  sortOrder: number;
  /** Per-option limit (POS join `maxLimit`), ≥ 1. Only applies while the modifier's
   *  limitIndividualModifierSelection is on; see lib/modifierSelectionRules. */
  maxQtyPerOption: number;
}

// Sheet 13: Allergen
export interface Allergen {
  id: number;
  name: string;
}

// Sheet 14: Tag
export interface Tag {
  id: number;
  name: string;
  icon?: string;     // lucide icon name, e.g. "Wine"
  color?: string;    // hex color, e.g. "#ef4444"
  isSystem?: boolean; // true = seeded by the app, cannot be deleted
}

// Sales Category — the POS revenue bucket an item reports into. Ships as its own
// sheet; ids 1-9 are POS defaults (isDefault), operator-created ones start at 34.
export interface SalesCategory {
  id: number;
  name: string;
  isDefault: boolean;
}

// Custom tax — a named rate that overrides the standard rate on assigned items.
export interface CustomTax {
  id: number;
  name: string;
  rate: number; // percent, e.g. 15 = 15%
}

// Sheet 15: Setting — per-entity status registry. Synthesized on export
// (one Active row per menu/category/item) and ignored on import.
export interface Setting {
  id: number;
  type: string;   // 'Menu' | 'Category' | 'Item'
  status: string; // always 'Active'
}

// =============================================================================
// Station Catalog
// =============================================================================

export interface Station {
  id: number;
  label?: string; // display-only; never exported
}

// =============================================================================
// Demo: modifier presets & per-item option overrides
// A separate layer over the shared ModifierModifierOption joins — never exported
// to Excel (the POS doesn't support it). Resolution lives in lib/optionOverrides.ts.
// =============================================================================

/** One option's override. Absent field = inherit from the layer below. */
export interface OptionOverride {
  modifierOptionId: number;
  hidden?: boolean;   // true = hide, false = explicitly show (beats a preset that hides it)
  price?: number;     // replaces the join's maxLimit for this option
}

/** A named, reusable override pattern owned by a modifier (e.g. Size Choice → "Coffee"). */
export interface ModifierPreset {
  id: number;
  modifierId: number;
  name: string;              // e.g. "Coffee"
  overrides: OptionOverride[];
  sortOrder: number;
}

/** Per (item, modifier) configuration. modifierId may be a top-level attached modifier or a nested child modifier reached through one. */
export interface ItemModifierConfig {
  itemId: number;
  modifierId: number;
  presetId: number | null;
  overrides: OptionOverride[];
}

export type OptionOverridePatch = { hidden?: boolean | null; price?: number | null }; // null = clear back to inherit; undefined = leave unchanged

// =============================================================================
// UI State Types
// =============================================================================

export type TabType = 'menu-builder' | 'modifier-library' | 'stations' | 'settings' | 'categories' | 'archive';
export type ViewMode = 'tree' | 'pos-preview' | 'kiosk-preview';

// =============================================================================
// Complete Excel Data Structure
// =============================================================================

export interface ExcelMenuData {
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
  salesCategories?: SalesCategory[];
  customTaxes?: CustomTax[];
}

// Helper type for creating new entities with auto-generated IDs
export type NewEntity<T> = Omit<T, 'id'>;

// =============================================================================
// AI Enhancement Types
// =============================================================================

export type AiPatchKind = 'item_station' | 'item_rename' | 'item_description' | 'category_rename';

export interface AiPatch {
  id: string;
  kind: AiPatchKind;
  entityId: number;
  /** Human-readable summary shown in the review table */
  label: string;
  /** Name of the model field being changed */
  field: string;
  from: string;
  to: string;
  confidence: 'high' | 'medium' | 'low';
  reason: string;
}

export interface AiEnhanceResult {
  patches: AiPatch[];
  /** New station names the AI inferred (may not exist in store yet) */
  newStations: string[];
  summary: string;
}
