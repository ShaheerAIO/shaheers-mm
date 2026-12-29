import { useState, useMemo, useEffect } from 'react';
import { useMenuStore } from '@/store/menuStore';
import { cn } from '@/lib/utils';
import { CircleSlash, Info, Minus, Plus } from 'lucide-react';
import { ModifierNoteBadge, OptionNoteBadge, useShareFeedback } from '@/contexts/ShareFeedbackContext';
import type {
  Item,
  Modifier,
  ModifierOption,
  ModifierModifierOption,
  ItemModifier,
} from '@/types/menu';
import {
  POS_OUT_OF_STOCK,
  POS_SELECTED,
  QSR_MOD_MULTI_TILE,
  QSR_MOD_TILE,
  QSR_SHARE_TILE,
  TSR_GRID,
  TSR_MOD_GROUP_TILE,
  TSR_SHARE_TILE,
  TSR_TILE,
  posColor,
  posLighten,
  posOptionPrice,
  posTint,
} from './posTileStyles';

/** Canonical modifier behavior type. Checks modType first, falls back to isOptional string for legacy data. */
export function getEffectiveModType(mod: Modifier): 'Required' | 'Push Optional' | 'Optional' {
  if (mod.modType === 'Push Optional' || mod.isOptional === 'Push Optional') return 'Push Optional';
  if (mod.modType === 'Required' || mod.isOptional === 'Required' || mod.isOptional === 'Select one') return 'Required';
  return 'Optional';
}

/** Small colored badge showing a modifier's Required / Push / Optional behavior. */
export function ModTypeBadge({ mod, className }: { mod: Modifier; className?: string }) {
  const t = getEffectiveModType(mod);
  const styles: Record<typeof t, string> = {
    Required: 'bg-destructive/10 text-destructive',
    'Push Optional': 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
    Optional: 'bg-muted text-muted-foreground',
  };
  const label = t === 'Push Optional' ? 'Push' : t;
  return (
    <span className={cn('shrink-0 text-[10px] px-1.5 py-0.5 rounded font-medium', styles[t], className)}>
      {label}
    </span>
  );
}

/** Short label for a modifier's Required / Push / Optional behavior. */
export function getModTypeLabel(mod: Modifier): string {
  const t = getEffectiveModType(mod);
  return t === 'Push Optional' ? 'Push' : t;
}

/** Soft gradient + left accent border for coloring an entire bar/row by modifier behavior (red/yellow/green). */
export function getModTypeBarClasses(mod: Modifier): string {
  const t = getEffectiveModType(mod);
  const styles: Record<typeof t, string> = {
    Required: 'border-l-2 border-l-red-500/70 bg-gradient-to-r from-red-500/10 via-red-500/[0.03] to-transparent',
    'Push Optional': 'border-l-2 border-l-yellow-500/70 bg-gradient-to-r from-yellow-500/15 via-yellow-500/[0.04] to-transparent',
    Optional: 'border-l-2 border-l-green-500/70 bg-gradient-to-r from-green-500/10 via-green-500/[0.03] to-transparent',
  };
  return styles[t];
}

/** Text color classes matching `getModTypeBarClasses`, for the label rendered on the bar. */
export function getModTypeLabelClasses(mod: Modifier): string {
  const t = getEffectiveModType(mod);
  const styles: Record<typeof t, string> = {
    Required: 'text-red-600 dark:text-red-400',
    'Push Optional': 'text-yellow-700 dark:text-yellow-400',
    Optional: 'text-green-600 dark:text-green-400',
  };
  return styles[t];
}

/** Solid dot color matching `getModTypeBarClasses`, for a small status indicator next to the label. */
export function getModTypeDotClasses(mod: Modifier): string {
  const t = getEffectiveModType(mod);
  const styles: Record<typeof t, string> = {
    Required: 'bg-red-500',
    'Push Optional': 'bg-yellow-500',
    Optional: 'bg-green-500',
  };
  return styles[t];
}

/**
 * True if the item has any attached modifier that — itself or via its nested
 * descendant modifiers — exposes at least one selectable option. This is the
 * open-gate for the modifier popup in both QSR and TSR. Items with no attached
 * modifiers (or whose modifiers have no options anywhere in the tree) fast-add
 * instead. Enforcement of required selections is handled separately by
 * `canPressDone`, so optional-only modifiers still open the popup (making their
 * options reachable) but won't block Done.
 */
export function itemHasPopupModifiers(
  itemId: number,
  itemModifiers: ItemModifier[],
  modifiers: Modifier[],
  modifierModifierOptions: ModifierModifierOption[],
  modifierOptions: ModifierOption[],
): boolean {
  const optionCountForModifier = (modifierId: number): number => {
    const joinCount = modifierModifierOptions.filter((mmo) => mmo.modifierId === modifierId).length;
    if (joinCount > 0) return joinCount;
    return modifierOptions.filter((o) => o.parentModifierId === modifierId).length;
  };

  // Recurse into nested modifiers using the same child resolution as canPressDone,
  // with a visited-set cycle guard against malformed/cyclic modifierIds.
  const modifierHasOptions = (mod: Modifier, visited: Set<number>): boolean => {
    if (visited.has(mod.id)) return false;
    visited.add(mod.id);
    const children = getChildModifiersForInit(mod, modifiers);
    if (children.length > 0) {
      return children.some((child) => modifierHasOptions(child, visited));
    }
    return optionCountForModifier(mod.id) > 0;
  };

  return itemModifiers
    .filter((im) => im.itemId === itemId)
    .some((im) => {
      const mod = modifiers.find((m) => m.id === im.modifierId);
      return mod ? modifierHasOptions(mod, new Set<number>()) : false;
    });
}

/** ItemModifiers often list nested mods explicitly; hide any mod that is a child of another linked mod. */
export function filterRootItemModifiers(linked: Modifier[], allModifiers: Modifier[]): Modifier[] {
  if (linked.length <= 1) return linked;
  return linked.filter((m) => {
    for (const p of linked) {
      if (p.id === m.id) continue;
      const children = getChildModifiersForInit(p, allModifiers);
      if (children.some((c) => c.id === m.id)) return false;
    }
    return true;
  });
}

export function getChildModifiersForInit(modifier: Modifier, allModifiers: Modifier[]): Modifier[] {
  if (modifier.modifierIds) {
    const fromIds = modifier.modifierIds
      .split(',')
      .map((id) => parseInt(id.trim(), 10))
      .filter((id) => !isNaN(id) && id > 0)
      .map((id) => allModifiers.find((m) => m.id === id))
      .filter((m): m is Modifier => m !== undefined);
    if (fromIds.length > 0) return fromIds;
  }
  return allModifiers.filter((m) => m.parentModifierId === modifier.id);
}

/** Seed defaults from join table, then overlay saved ticket selections (edit flows). */
export function buildInitialModifierState(
  item: Item,
  initialSelectedOptions: Record<number, number[]> | undefined,
  itemModifiers: ItemModifier[],
  modifiers: Modifier[],
  modifierModifierOptions: ModifierModifierOption[],
  modifierOptions: ModifierOption[],
): { selectedOptions: Record<number, number[]> } {
  const defaults: Record<number, number[]> = {};
  const seedDefaults = (modId: number) => {
    const defaultOpts = modifierModifierOptions
      .filter((mmo) => mmo.modifierId === modId && mmo.isDefaultSelected)
      .map((mmo) => mmo.modifierOptionId);
    if (defaultOpts.length > 0) defaults[modId] = defaultOpts;
    const mod = modifiers.find((m) => m.id === modId);
    if (!mod) return;
    const childIds: number[] = mod.modifierIds
      ? mod.modifierIds
          .split(',')
          .map((id) => parseInt(id.trim(), 10))
          .filter((id) => !isNaN(id) && id > 0)
      : modifiers.filter((m) => m.parentModifierId === modId).map((m) => m.id);
    childIds.forEach(seedDefaults);
  };
  itemModifiers.filter((im) => im.itemId === item.id).forEach((im) => seedDefaults(im.modifierId));

  const merged: Record<number, number[]> = { ...defaults };
  if (initialSelectedOptions) {
    for (const [key, arr] of Object.entries(initialSelectedOptions)) {
      const id = Number(key);
      if (!isNaN(id) && Array.isArray(arr)) merged[id] = [...arr];
    }
  }

  return { selectedOptions: merged };
}

interface ModifierPanelProps {
  item: Item;
  categoryColor: string;
  onDone: (item: Item, selectedOptions: Record<number, number[]>, qty: number, specialRequest: string) => void;
  onCancel: () => void;
  /** When reopening a ticket line (QSR), pass saved selections so required mods stay satisfied. */
  initialSelectedOptions?: Record<number, number[]>;
  initialQty?: number;
  initialSpecialRequest?: string;
  /** When true, POS ticket overlay should dim (same condition as Done disabled: !canPressDone). */
  onTicketBlockChange?: (blocked: boolean) => void;
  /** QSR: stacked group rows (`qsr_modifier_layout.xml`). TSR: group tile grid (`TsrModifierGroupAdapter.kt`). */
  variant?: 'qsr' | 'tsr';
  /** Reopened ticket line: the POS labels Cancel "Remove". */
  isEditing?: boolean;
}

/** Both the POS and the kiosk cap a special request at 50 characters. */
export const SPECIAL_REQUEST_MAX = 50;

type OptionEntry = {
  modifierOptionId: number;
  option?: ModifierOption;
  isDefaultSelected: boolean;
  maxQtyPerOption?: number;
  maxLimit: number;
};

export function ModifierPanel({
  item,
  categoryColor,
  onDone,
  onCancel,
  initialSelectedOptions,
  initialQty,
  initialSpecialRequest = '',
  onTicketBlockChange,
  variant = 'qsr',
  isEditing = false,
}: ModifierPanelProps) {
  const { itemModifiers, modifiers, modifierModifierOptions, modifierOptions } = useMenuStore();

  const attachedModifiers = useMemo(() => {
    const raw = itemModifiers
      .filter((im) => im.itemId === item.id)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((im) => modifiers.find((m) => m.id === im.modifierId))
      .filter((m): m is Modifier => m !== undefined);
    return filterRootItemModifiers(raw, modifiers);
  }, [itemModifiers, item.id, modifiers]);

  /** Per root modifier: drill path into nested groups (Left→sauces, etc.). */
  const [drillPathByRoot, setDrillPathByRoot] = useState<Record<number, number[]>>({});
  useEffect(() => {
    setDrillPathByRoot({});
  }, [item.id]);
  const [initialBundle] = useState(() =>
    buildInitialModifierState(
      item,
      initialSelectedOptions,
      itemModifiers,
      modifiers,
      modifierModifierOptions,
      modifierOptions,
    ),
  );
  // The Android POS has no pizza side picker (`pizzaSelection` is "not in pos" —
  // android-pos commons Modifier.kt:63). Pizza groups are ordinary option tiles here;
  // halves are built from nested modifiers (TOPPINGS → WHOLE / H&H → LEFT / RIGHT).
  const [selectedOptions, setSelectedOptions] = useState(() => initialBundle.selectedOptions);

  const [qty, setQty] = useState(() => initialQty ?? 1);
  const [specialRequest, setSpecialRequest] = useState(initialSpecialRequest);

  // Size gating: find any size modifier; toppings are locked until size is chosen
  const sizeModifier = attachedModifiers.find((m) => m.isSizeModifier) ?? null;
  const sizeIsSelected = sizeModifier
    ? (selectedOptions[sizeModifier.id]?.length ?? 0) > 0
    : true;

  const getOptions = (modifierId: number) => {
    const joinEntries = modifierModifierOptions.filter((mmo) => mmo.modifierId === modifierId);

    const parentLinked = modifierOptions.filter((o) => o.parentModifierId === modifierId);

    if (joinEntries.length > 0) {
      // Primary path: options linked via join table
      return joinEntries
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((mmo) => ({
          ...mmo,
          option: modifierOptions.find((o) => o.id === mmo.modifierOptionId),
        }))
        .filter((o) => o.option !== undefined);
    }

    // Fallback: options linked only via parentModifierId on ModifierOption
    return parentLinked.map((o, idx) => ({
      modifierId,
      modifierOptionId: o.id,
      isDefaultSelected: false,
      maxLimit: 0,
      optionDisplayName: o.optionName,
      sortOrder: idx,
      maxQtyPerOption: 1,
      option: o,
    }));
  };

  const toggleOption = (
    modifierId: number,
    optionId: number,
    multiSelect: boolean,
    maxSelector: number,
    noMaxSelection: boolean,
  ) => {
    // Treat as multi-select if the flag is set, if there's no max, or if max > 1
    const isMultiSelect = multiSelect || noMaxSelection || maxSelector > 1;
    setSelectedOptions((prev) => {
      const current = prev[modifierId] ?? [];
      if (isMultiSelect) {
        if (current.includes(optionId)) {
          return { ...prev, [modifierId]: current.filter((id) => id !== optionId) };
        }
        if (!noMaxSelection && maxSelector > 0 && current.length >= maxSelector) return prev;
        return { ...prev, [modifierId]: [...current, optionId] };
      }
      // Single-select: second click on the same option clears selection
      if (current.length === 1 && current[0] === optionId) {
        return { ...prev, [modifierId]: [] };
      }
      return { ...prev, [modifierId]: [optionId] };
    });
  };

  /** Increment an option by one occurrence (for maxQtyPerOption > 1). */
  const incrementOption = (
    modifierId: number,
    optionId: number,
    multiSelect: boolean,
    maxQty: number, // 0 = unlimited
    maxSelector: number,
    noMaxSelection: boolean,
  ) => {
    const isMultiSelect = multiSelect || noMaxSelection || maxSelector > 1;
    setSelectedOptions((prev) => {
      const current = prev[modifierId] ?? [];
      const currentCount = current.filter((id) => id === optionId).length;
      // Per-option cap
      if (maxQty > 0 && currentCount >= maxQty) return prev;
      // Total-selections cap
      if (!noMaxSelection && maxSelector > 0 && current.length >= maxSelector) return prev;
      if (!isMultiSelect) {
        // Single-select: if a different option is already chosen, replace it
        const otherIds = current.filter((id) => id !== optionId);
        if (otherIds.length > 0) {
          return { ...prev, [modifierId]: [optionId] };
        }
      }
      return { ...prev, [modifierId]: [...current, optionId] };
    });
  };

  /** Decrement an option by one occurrence. */
  const decrementOption = (modifierId: number, optionId: number) => {
    setSelectedOptions((prev) => {
      const current = prev[modifierId] ?? [];
      const idx = current.lastIndexOf(optionId);
      if (idx === -1) return prev;
      const next = [...current];
      next.splice(idx, 1);
      return { ...prev, [modifierId]: next };
    });
  };

  const getChildModifiers = (modifier: Modifier): Modifier[] => {
    // Primary: explicit comma-separated modifierIds on the parent
    if (modifier.modifierIds) {
      const fromIds = modifier.modifierIds
        .split(',')
        .map((id) => parseInt(id.trim()))
        .filter((id) => !isNaN(id) && id > 0)
        .map((id) => modifiers.find((m) => m.id === id))
        .filter((m): m is Modifier => m !== undefined);
      if (fromIds.length > 0) return fromIds;
    }
    // Fallback: find modifiers that declare this modifier as their parent
    // (Excel exports parentModifierId on children but not modifierIds on parents)
    return modifiers.filter((m) => m.parentModifierId === modifier.id);
  };

  /** Total selected options anywhere in this modifier's subtree (leaves hold the selections). */
  const subtreeSelectionCount = (mod: Modifier, visited: Set<number> = new Set()): number => {
    if (visited.has(mod.id)) return 0;
    visited.add(mod.id);
    const children = getChildModifiers(mod);
    if (children.length > 0) {
      return children.reduce((sum, c) => sum + subtreeSelectionCount(c, visited), 0);
    }
    return selectedOptions[mod.id]?.length ?? 0;
  };

  /** True if any leaf in this modifier's subtree exposes selectable options. */
  const subtreeHasOptions = (mod: Modifier, visited: Set<number> = new Set()): boolean => {
    if (visited.has(mod.id)) return false;
    visited.add(mod.id);
    const children = getChildModifiers(mod);
    if (children.length > 0) return children.some((c) => subtreeHasOptions(c, visited));
    return getOptions(mod.id).length > 0;
  };

  /** True when every modifier group meets min/max (and Required implies at least minSelector, min 1). */
  const canPressDone = useMemo(() => {
    if (attachedModifiers.length === 0) return true;
    if (sizeModifier && !sizeIsSelected) return false;

    const optionCountForModifier = (modifierId: number) => {
      const joinEntries = modifierModifierOptions.filter((mmo) => mmo.modifierId === modifierId);
      if (joinEntries.length > 0) return joinEntries.length;
      return modifierOptions.filter((o) => o.parentModifierId === modifierId).length;
    };

    const checkModifier = (mod: Modifier, isChild = false): boolean => {
      // POS contract (verified against android-pos: TsrModifierManagerImpl.
      // areRequiredNestedSatisfied + TsrMenuFragment.checkForMinSelectionModifiers):
      // a REQUIRED child is always enforced, even untouched — the parent cannot
      // override it. An OPTIONAL child's own Min applies only once it is engaged
      // (has any selection in its subtree); the parent's engaged-children
      // Min/Max decide whether it must be engaged at all.
      if (isChild && getEffectiveModType(mod) !== 'Required' && subtreeSelectionCount(mod) === 0) return true;
      const children = getChildModifiers(mod);
      if (children.length > 0) {
        // A nested container's own Min/Max constrain how many of its child
        // modifiers the guest engages with (a child is engaged when anything in
        // its subtree is selected). Each child's internal option rules are then
        // checked independently below.
        const selectable = children.filter((c) => subtreeHasOptions(c));
        if (selectable.length > 0) {
          const engaged = selectable.filter((c) => subtreeSelectionCount(c) > 0).length;
          const minEngaged = isChild
            ? mod.minSelector
            : getEffectiveModType(mod) === 'Required'
              ? Math.max(mod.minSelector, 1)
              : mod.minSelector;
          const maxEngaged =
            mod.noMaxSelection || mod.maxSelector <= 0 ? Number.POSITIVE_INFINITY : mod.maxSelector;
          if (engaged < Math.min(minEngaged, selectable.length) || engaged > maxEngaged) return false;
        }
        return children.every((child) => checkModifier(child, true));
      }
      if (optionCountForModifier(mod.id) === 0) return true;

      const count = selectedOptions[mod.id]?.length ?? 0;
      // Nested children: Min is the source of truth (0 = optional, >=1 = required).
      // Top-level modifiers keep the modType-driven rule.
      const minReq = isChild
        ? mod.minSelector
        : getEffectiveModType(mod) === 'Required'
          ? Math.max(mod.minSelector, 1)
          : mod.minSelector;
      const maxReq = mod.noMaxSelection ? Number.POSITIVE_INFINITY : mod.maxSelector;
      return count >= minReq && count <= maxReq;
    };

    return attachedModifiers.every((mod) => checkModifier(mod));
  }, [
    attachedModifiers,
    selectedOptions,
    sizeModifier,
    sizeIsSelected,
    modifiers,
    modifierModifierOptions,
    modifierOptions,
  ]);

  useEffect(() => {
    onTicketBlockChange?.(!canPressDone);
    return () => {
      onTicketBlockChange?.(false);
    };
  }, [canPressDone, onTicketBlockChange]);


  const isTsr = variant === 'tsr';
  /** On the client share page tiles make room for the feedback badge. */
  const shareTile = useShareFeedback() !== null && (isTsr ? TSR_SHARE_TILE : QSR_SHARE_TILE);
  const color = posColor(categoryColor);
  /** TSR: which top-level group is open below the group grid (the first one to start). */
  const [openRootId, setOpenRootId] = useState<number | null>(() => attachedModifiers[0]?.id ?? null);

  const isRequired = (mod: Modifier) => getEffectiveModType(mod) === 'Required';
  const maxBadge = (mod: Modifier) => (!mod.noMaxSelection && mod.maxSelector > 0 ? mod.maxSelector : null);

  /** Required "*" and max badge shown on group / sub-group tiles. */
  const groupMarks = (mod: Modifier, starClass: string) => {
    const max = maxBadge(mod);
    return (
      <>
        {isRequired(mod) && (
          <span className={cn('absolute right-[5px] top-[3px] text-[17px] font-medium leading-none', starClass)}>*</span>
        )}
        {max !== null && (
          <span className="absolute bottom-[3px] right-[3px] flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-black/60 px-[3px] text-[9px] font-medium leading-none text-white">
            {max}
          </span>
        )}
      </>
    );
  };

  /** One option tile. Taps past a limit are ignored, as on the POS (no greying). */
  const renderOptionTile = (mod: Modifier, entry: OptionEntry, nestedParent: boolean, blocked: boolean) => {
    const { modifierOptionId, option, isDefaultSelected, maxQtyPerOption = 1, maxLimit } = entry;
    const price = typeof maxLimit === 'number' && maxLimit > 0 ? maxLimit : 0;
    const activeSelections = selectedOptions[mod.id];
    const isMultiQty = maxQtyPerOption !== 1;
    const count = activeSelections?.filter((id) => id === modifierOptionId).length ?? 0;
    const isSelected = isMultiQty
      ? count > 0
      : activeSelections !== undefined
        ? activeSelections.includes(modifierOptionId)
        : isDefaultSelected;
    const outOfStock = option?.isStockAvailable === false;
    const name = option?.posDisplayName || option?.optionName;
    const tap = () => {
      if (blocked || outOfStock) return;
      if (isMultiQty) {
        incrementOption(mod.id, modifierOptionId, mod.multiSelect, maxQtyPerOption, mod.maxSelector, mod.noMaxSelection);
      } else {
        toggleOption(mod.id, modifierOptionId, mod.multiSelect, mod.maxSelector, mod.noMaxSelection);
      }
    };

    // QSR: category colour at 30% (10% + 1dp border under a nested parent). TSR: #2F2F34 with a bar lightened 40%.
    const frame = isTsr ? `${TSR_TILE} border-l-[10px]` : isMultiQty ? QSR_MOD_MULTI_TILE : QSR_MOD_TILE;
    const style = isTsr
      ? { borderLeftColor: posLighten(color, 40) }
      : outOfStock || isSelected
        ? undefined
        : nestedParent
          ? { backgroundColor: posTint(color, 10), boxShadow: `inset 0 0 0 1px ${color}` }
          : { backgroundColor: posTint(color, 30) };
    const tileClass = cn(
      `relative ${frame} box-border flex shrink-0 flex-col overflow-hidden rounded-[5px] px-[5px] pb-[3px] pt-[12px] text-left`,
      outOfStock
        ? POS_OUT_OF_STOCK
        : isSelected
          ? POS_SELECTED
          : isTsr
            ? 'bg-[hsl(var(--pos-surface))] text-white'
            : 'text-white',
      shareTile,
    );
    const label = (
      <>
        {price > 0 && (
          <span className="absolute right-[4px] top-[2px] text-[10px] leading-none tabular-nums">
            {posOptionPrice(price)}
          </span>
        )}
        <span className={cn('line-clamp-2 leading-[1.2]', isTsr ? 'text-[13px]' : 'text-[12px]')}>{name}</span>
        {option && <OptionNoteBadge option={option} modifier={mod} className="absolute left-1 top-1" />}
      </>
    );

    if (isMultiQty) {
      // Multiplier tile: name over a 24dp −/count/+ control (`qsr_mod_multi_layout.xml`).
      return (
        <div key={modifierOptionId} className={tileClass} style={style}>
          {label}
          <div className="mt-auto flex items-center justify-center gap-[6px]">
            <button
              type="button"
              aria-label="Decrease quantity"
              onClick={() => decrementOption(mod.id, modifierOptionId)}
              className="flex h-[18px] w-[18px] items-center justify-center rounded-full bg-[hsl(var(--pos-oos-bg))] text-white"
            >
              <Minus className="h-3 w-3" />
            </button>
            <span className="min-w-[12px] text-center text-[11px] tabular-nums">{count}</span>
            <button
              type="button"
              aria-label="Increase quantity"
              onClick={tap}
              className="flex h-[18px] w-[18px] items-center justify-center rounded-full bg-[hsl(var(--pos-primary))] text-white"
            >
              <Plus className="h-3 w-3" />
            </button>
          </div>
        </div>
      );
    }

    return (
      <button
        key={modifierOptionId}
        type="button"
        onClick={tap}
        className={cn(tileClass, 'justify-center transition-transform active:scale-[0.96]')}
        style={style}
      >
        {label}
        {outOfStock && <CircleSlash className="absolute bottom-[3px] right-[3px] h-[14px] w-[14px]" aria-label="Out of stock" />}
      </button>
    );
  };

  /** Sub-group tile (a nested modifier that drills down). */
  const renderSubGroupTile = (child: Modifier, isOpen: boolean, onClick: () => void) => (
    <button
      key={child.id}
      type="button"
      onClick={onClick}
      className={cn(
        'relative box-border flex shrink-0 items-center overflow-hidden rounded-[5px] px-[6px] text-left',
        isTsr ? `${TSR_TILE} border-l-[10px]` : QSR_MOD_TILE,
        isOpen ? POS_SELECTED : isTsr ? 'bg-[hsl(var(--pos-surface))] text-white' : 'text-white',
        shareTile,
      )}
      style={
        isTsr
          ? { borderLeftColor: posLighten(color, 20) }
          : isOpen
            ? undefined
            : { backgroundColor: posTint(color, 30) }
      }
    >
      <span className={cn('line-clamp-3 leading-[1.2]', isTsr ? 'text-[13px]' : 'text-[12px]')}>
        {child.posDisplayName || child.modifierName}
      </span>
      {groupMarks(child, isTsr ? 'text-[hsl(var(--pos-hold))]' : 'text-white')}
      <ModifierNoteBadge modifier={child} className="absolute right-5 top-1" />
    </button>
  );

  const levelGrid = isTsr ? TSR_GRID : 'flex flex-wrap gap-[6px]';

  /**
   * A modifier's level: its option tiles, or its sub-group tiles with the open child's level
   * stacked beneath (android-pos `QsrModifierGroupAdapter.kt:212-251, 393-399`).
   * `blocked` = an ancestor's engaged-children Max is reached and this branch is untouched.
   */
  const renderLevel = (
    mod: Modifier,
    depth: number,
    path: number[],
    onPathChange: (next: number[]) => void,
    blocked = false,
  ): JSX.Element => {
    const children = getChildModifiers(mod);
    if (children.length === 0) {
      const options = getOptions(mod.id);
      return (
        <div className={levelGrid}>
          {options.map((o) => renderOptionTile(mod, o, depth > 0, blocked))}
          {options.length === 0 && <p className="py-3 text-[11px] text-[hsl(var(--pos-text-muted))]">No options defined</p>}
        </div>
      );
    }

    const engagedChildIds = new Set(children.filter((c) => subtreeSelectionCount(c) > 0).map((c) => c.id));
    const maxEngaged = mod.noMaxSelection || mod.maxSelector <= 0 ? Number.POSITIVE_INFINITY : mod.maxSelector;
    const atMaxEngaged = engagedChildIds.size >= maxEngaged;
    const openChild = path[depth] !== undefined ? children.find((c) => c.id === path[depth]) : undefined;

    return (
      <div className="flex min-w-0 flex-col gap-[6px]">
        <div className={levelGrid}>
          {children.map((child) =>
            renderSubGroupTile(child, openChild?.id === child.id, () =>
              onPathChange(path[depth] === child.id ? path.slice(0, depth) : [...path.slice(0, depth), child.id]),
            ),
          )}
        </div>
        {openChild &&
          renderLevel(
            openChild,
            depth + 1,
            path,
            onPathChange,
            blocked || (atMaxEngaged && !engagedChildIds.has(openChild.id)),
          )}
      </div>
    );
  };

  const renderModifierBody = (rootMod: Modifier) => {
    const path = drillPathByRoot[rootMod.id] ?? [];
    const onPathChange = (next: number[]) => setDrillPathByRoot((s) => ({ ...s, [rootMod.id]: next }));
    return renderLevel(rootMod, 0, path, onPathChange);
  };

  const isLocked = (mod: Modifier) => !mod.isSizeModifier && !sizeIsSelected && sizeModifier !== null;

  const outlineBtn =
    'flex items-center justify-center rounded-[5px] border border-[hsl(var(--pos-tertiary))] text-[11px] font-medium text-white';
  const doneBtn = cn(
    'flex items-center justify-center rounded-[5px] bg-[hsl(var(--pos-primary))] text-[11px] font-medium text-white',
    !canPressDone && 'cursor-not-allowed opacity-50',
  );
  const pressDone = () => {
    if (canPressDone) onDone(item, selectedOptions, qty, specialRequest.trim());
  };

  /** After the last modifier. The POS takes the same text in a popup (`layout_special_request_popup.xml`). */
  const specialRequestBox = item.isSpecialRequest && (
    <label className="mt-[12px] block max-w-[520px]">
      <span className="text-[12px] font-medium text-white">Special Request</span>
      <textarea
        value={specialRequest}
        onChange={(e) => setSpecialRequest(e.target.value)}
        maxLength={SPECIAL_REQUEST_MAX}
        rows={2}
        placeholder="Enter Special Request"
        className="mt-[4px] block w-full resize-none rounded-[5px] border border-[hsl(var(--pos-divider))] bg-[hsl(var(--pos-surface))] px-[8px] py-[6px] text-[12px] text-white placeholder:text-[hsl(var(--pos-text-muted))] focus:border-[hsl(var(--pos-tertiary))] focus:outline-none"
      />
    </label>
  );

  return (
    <div
      className={cn(
        'flex min-h-0 flex-1 flex-col overflow-hidden',
        isTsr ? 'bg-[hsl(var(--pos-bar))]' : 'bg-[hsl(var(--pos-shell))]',
      )}
    >
      {/* Header: [Main Menu] name ⓘ · Re-order · − qty + · Cancel · Done (`qsr_modifier_layout.xml:20-248`) */}
      <div className={cn('flex shrink-0 items-center gap-[8px] px-[8px]', isTsr ? 'h-[72px]' : 'h-[44px]')}>
        {!isTsr && (
          <button
            type="button"
            onClick={onCancel}
            className="flex h-[30px] w-[16%] min-w-[72px] shrink-0 items-center justify-center rounded-[10px] bg-[hsl(var(--pos-primary))] text-[11px] font-medium text-white"
          >
            Main Menu
          </button>
        )}
        <div className="flex min-w-0 flex-1 items-center gap-[4px]">
          <span className={cn('truncate font-semibold text-white', isTsr ? 'text-[13px]' : 'text-[10px]')}>
            {item.posDisplayName || item.itemName}
          </span>
          <Info className="h-[14px] w-[14px] shrink-0 text-[hsl(var(--pos-text-muted))]" aria-hidden />
        </div>
        <button type="button" className={cn(outlineBtn, 'h-[30px] shrink-0 px-[10px]')}>
          Re-order
        </button>
        <div className="flex shrink-0 items-center gap-[4px]">
          <button
            type="button"
            aria-label="Decrease quantity"
            onClick={() => setQty((q) => Math.max(1, q - 1))}
            className="flex h-[30px] w-[30px] items-center justify-center rounded-full bg-[hsl(var(--pos-oos-bg))] text-white"
          >
            <Minus className="h-4 w-4" />
          </button>
          <span className="flex h-[30px] min-w-[30px] items-center justify-center rounded-[5px] border border-[hsl(var(--pos-divider))] text-[12px] tabular-nums text-white">
            {qty}
          </span>
          <button
            type="button"
            aria-label="Increase quantity"
            onClick={() => setQty((q) => q + 1)}
            className="flex h-[30px] w-[30px] items-center justify-center rounded-full bg-[hsl(var(--pos-primary))] text-white"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>
        <button
          type="button"
          onClick={onCancel}
          className={cn(outlineBtn, 'h-[30px] shrink-0', isTsr ? 'w-[80px]' : 'w-[70px]')}
        >
          {isEditing ? 'Remove' : 'Cancel'}
        </button>
        <button
          type="button"
          disabled={!canPressDone}
          onClick={pressDone}
          title={!canPressDone ? 'Select all required modifier options or use Cancel' : undefined}
          className={cn(doneBtn, 'h-[30px] shrink-0', isTsr ? 'w-[80px]' : 'w-[65px]')}
        >
          Done
        </button>
      </div>

      {sizeModifier && !sizeIsSelected && (
        <div className="shrink-0 border-y border-[hsl(var(--pos-panel))] px-3 py-1.5 text-center text-[11px] text-[hsl(var(--pos-text-muted))]">
          Select a size to unlock the other modifiers
        </div>
      )}

      {attachedModifiers.length === 0 ? (
        <div className="flex flex-1 items-center justify-center p-4 text-[12px] text-[hsl(var(--pos-text-muted))]">
          No modifiers for this item
        </div>
      ) : isTsr ? (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-[8px] pb-[8px]">
          {/* Group grid: 162×100px tiles with a category-colour bar; satisfied = #9AA4D9 stroke, open = selected */}
          <div className={TSR_GRID}>
            {attachedModifiers.map((mod) => {
              const isOpen = openRootId === mod.id;
              const satisfied = subtreeSelectionCount(mod) > 0;
              return (
                <button
                  key={mod.id}
                  type="button"
                  onClick={() => setOpenRootId(mod.id)}
                  className={cn(
                    `relative ${TSR_MOD_GROUP_TILE} box-border flex items-center overflow-hidden rounded-[5px] border-l-[10px] px-[8px] text-left text-white`,
                    isOpen
                      ? POS_SELECTED
                      : cn(
                          'bg-[hsl(var(--pos-surface))]',
                          satisfied && 'shadow-[inset_0_0_0_2px_hsl(var(--pos-tertiary))]',
                        ),
                    isLocked(mod) && 'opacity-50',
                    shareTile && 'pt-[25px]',
                  )}
                  style={{ borderLeftColor: color }}
                >
                  <span className="line-clamp-3 text-[13px] leading-[1.2]">{mod.posDisplayName || mod.modifierName}</span>
                  {groupMarks(mod, 'text-[hsl(var(--pos-hold))]')}
                  <ModifierNoteBadge modifier={mod} className="absolute right-5 top-1" />
                </button>
              );
            })}
          </div>
          {(() => {
            const open = attachedModifiers.find((m) => m.id === openRootId);
            if (!open) return null;
            return (
              <div className="mt-[10px] border-t border-[hsl(var(--pos-divider))] pt-[10px]">
                {isLocked(open) ? (
                  <p className="text-[11px] text-[hsl(var(--pos-text-muted))]">Select a size first to unlock.</p>
                ) : (
                  renderModifierBody(open)
                )}
              </div>
            );
          })()}
          {specialRequestBox}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-[8px] pb-[8px]">
          {/* One row per group: group tile on the left, its options (or sub-groups) to the right */}
          <div className="flex flex-col gap-[8px]">
            {attachedModifiers.map((mod) => (
              <div key={mod.id} className="flex items-start gap-[6px]">
                <div
                  className={cn(
                    `relative ${QSR_MOD_TILE} box-border flex shrink-0 items-center overflow-hidden rounded-[5px] px-[6px] text-left text-[12px] leading-[1.2] text-black`,
                    isLocked(mod) && 'opacity-50',
                    shareTile,
                  )}
                  style={{ backgroundColor: color }}
                >
                  <span className="line-clamp-3">{mod.posDisplayName || mod.modifierName}</span>
                  {groupMarks(mod, 'text-black')}
                  <ModifierNoteBadge modifier={mod} className="absolute right-5 top-1" />
                </div>
                <div className="min-w-0 flex-1">
                  {isLocked(mod) ? (
                    <p className="py-3 text-[11px] text-[hsl(var(--pos-text-muted))]">Select a size first to unlock.</p>
                  ) : (
                    renderModifierBody(mod)
                  )}
                </div>
              </div>
            ))}
          </div>
          {specialRequestBox}
        </div>
      )}
    </div>
  );
}
