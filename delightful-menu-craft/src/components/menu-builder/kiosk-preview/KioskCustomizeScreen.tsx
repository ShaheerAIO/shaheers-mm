import { useMemo, useState } from 'react';
import { useMenuStore } from '@/store/menuStore';
import { cn } from '@/lib/utils';
import { ChevronLeft, Minus, Plus, UtensilsCrossed } from 'lucide-react';
import type { Item, Modifier, ModifierOption } from '@/types/menu';
import { ModifierNoteBadge, OptionNoteBadge } from '@/contexts/ShareFeedbackContext';
import { effectiveUnitPrice } from '@/lib/posPricing';
import {
  PIZZA_SIDES,
  PIZZA_SIDE_LABELS,
  isPizzaGroup,
  pizzaSelectedIds,
  pizzaToppingLimit,
  seedPizzaSides,
  tapPizzaSide,
  type PizzaSelections,
  type PizzaSide,
} from '@/lib/pizza';
import {
  getEffectiveModType,
  buildInitialModifierState,
  getChildModifiersForInit,
  filterRootItemModifiers,
} from '../pos-preview/ModifierPanel';

interface KioskCustomizeScreenProps {
  item: Item;
  initialSelectedOptions?: Record<number, number[]>;
  initialQty?: number;
  initialPizzaSides?: PizzaSelections;
  cartCount: number;
  onAddToCart: (
    item: Item,
    selectedOptions: Record<number, number[]>,
    qty: number,
    pizzaSides: PizzaSelections,
  ) => void;
  onViewCart: () => void;
  onBack: () => void;
}

/** Green "Required" / gray "Optional" (or "Pre-selected") badge per group. */
function ruleBadge(mod: Modifier) {
  const et = getEffectiveModType(mod);
  if (et === 'Required') return { label: 'Required', className: 'bg-[#3FBF8F] text-white' };
  if (et === 'Push Optional') return { label: 'Pre-selected', className: 'bg-[#B7B7B7] text-white' };
  return { label: 'Optional', className: 'bg-[#B7B7B7] text-white' };
}

/** Coral helper line under a group heading ("Select 1" / "Select any (optional)"). */
function selectionHint(mod: Modifier): string {
  const et = getEffectiveModType(mod);
  if (et === 'Required') {
    const max = mod.noMaxSelection ? 0 : mod.maxSelector;
    if (max === 1) return 'Select 1';
    if (mod.minSelector > 0) return `Select ${mod.minSelector}${max > mod.minSelector ? `–${max}` : ''}`;
    return max > 0 ? `Select up to ${max}` : 'Select any';
  }
  return 'Select any (optional)';
}

/**
 * Kiosk item-customize screen. Visuals mirror the kiosk design (centered hero
 * image, colored rule badges, chip-style options); the selection/validity/
 * pricing logic mirrors the POS ModifierPanel so subtotals match exactly.
 */
export function KioskCustomizeScreen({
  item,
  initialSelectedOptions,
  initialQty,
  initialPizzaSides,
  cartCount,
  onAddToCart,
  onViewCart,
  onBack,
}: KioskCustomizeScreenProps) {
  const { itemModifiers, modifiers, modifierModifierOptions, modifierOptions } = useMenuStore();
  const [imgError, setImgError] = useState(false);

  const attachedModifiers = useMemo(() => {
    const raw = itemModifiers
      .filter((im) => im.itemId === item.id)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((im) => modifiers.find((m) => m.id === im.modifierId))
      .filter((m): m is Modifier => m !== undefined);
    return filterRootItemModifiers(raw, modifiers);
  }, [itemModifiers, item.id, modifiers]);

  const [{ selectedOptions: seededSelections }] = useState(() =>
    buildInitialModifierState(
      item,
      initialSelectedOptions,
      itemModifiers,
      modifiers,
      modifierModifierOptions,
      modifierOptions,
    ),
  );
  const [selectedOptions, setSelectedOptions] = useState(seededSelections);
  /** Pizza groups: which side each selected topping is on (defaults start on the whole pizza). */
  const [pizzaSides, setPizzaSides] = useState<PizzaSelections>(() => {
    const seeded: PizzaSelections = {};
    for (const mod of attachedModifiers) {
      if (isPizzaGroup(mod, true)) {
        seeded[mod.id] = seedPizzaSides(seededSelections[mod.id] ?? [], initialPizzaSides?.[mod.id]);
      }
    }
    return seeded;
  });
  const [qty, setQty] = useState(() => initialQty ?? 1);

  const sizeModifier = attachedModifiers.find((m) => m.isSizeModifier) ?? null;
  const sizeIsSelected = sizeModifier
    ? (selectedOptions[sizeModifier.id]?.length ?? 0) > 0
    : true;

  /** Options for a modifier: primary join-table path, fallback to parentModifierId. */
  const getOptions = (modifierId: number) => {
    const joinEntries = modifierModifierOptions.filter((mmo) => mmo.modifierId === modifierId);
    if (joinEntries.length > 0) {
      return joinEntries
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((mmo) => ({ ...mmo, option: modifierOptions.find((o) => o.id === mmo.modifierOptionId) }))
        .filter((o) => o.option !== undefined);
    }
    return modifierOptions
      .filter((o) => o.parentModifierId === modifierId)
      .map((o, idx) => ({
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

  const getChildModifiers = (modifier: Modifier) => getChildModifiersForInit(modifier, modifiers);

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

  const toggleOption = (mod: Modifier, optionId: number) => {
    const isMultiSelect = mod.multiSelect || mod.noMaxSelection || mod.maxSelector > 1;
    setSelectedOptions((prev) => {
      const current = prev[mod.id] ?? [];
      if (isMultiSelect) {
        if (current.includes(optionId)) {
          return { ...prev, [mod.id]: current.filter((id) => id !== optionId) };
        }
        if (!mod.noMaxSelection && mod.maxSelector > 0 && current.length >= mod.maxSelector) return prev;
        return { ...prev, [mod.id]: [...current, optionId] };
      }
      if (current.length === 1 && current[0] === optionId) {
        return { ...prev, [mod.id]: [] };
      }
      return { ...prev, [mod.id]: [optionId] };
    });
  };

  const incrementOption = (mod: Modifier, optionId: number, maxQty: number) => {
    setSelectedOptions((prev) => {
      const current = prev[mod.id] ?? [];
      const currentCount = current.filter((id) => id === optionId).length;
      if (maxQty > 0 && currentCount >= maxQty) return prev;
      if (!mod.noMaxSelection && mod.maxSelector > 0 && current.length >= mod.maxSelector) return prev;
      return { ...prev, [mod.id]: [...current, optionId] };
    });
  };

  /** Pizza topping: put it on / move it to / take it off a side; each topping counts once toward Max. */
  const tapSide = (mod: Modifier, optionId: number, side: PizzaSide) => {
    const next = tapPizzaSide(pizzaSides[mod.id] ?? {}, optionId, side, pizzaToppingLimit(mod));
    setPizzaSides((prev) => ({ ...prev, [mod.id]: next }));
    const order = getOptions(mod.id).map((o) => o.modifierOptionId);
    setSelectedOptions((prev) => ({ ...prev, [mod.id]: pizzaSelectedIds(next, order) }));
  };

  const decrementOption = (mod: Modifier, optionId: number) => {
    setSelectedOptions((prev) => {
      const current = prev[mod.id] ?? [];
      const idx = current.lastIndexOf(optionId);
      if (idx === -1) return prev;
      const next = [...current];
      next.splice(idx, 1);
      return { ...prev, [mod.id]: next };
    });
  };

  /** Every group meets min/max (Required implies min 1); size must be chosen first. */
  const canAddToCart = useMemo(() => {
    if (attachedModifiers.length === 0) return true;
    if (sizeModifier && !sizeIsSelected) return false;

    const optionCount = (modifierId: number) => {
      const join = modifierModifierOptions.filter((mmo) => mmo.modifierId === modifierId);
      if (join.length > 0) return join.length;
      return modifierOptions.filter((o) => o.parentModifierId === modifierId).length;
    };

    const check = (mod: Modifier, isChild = false): boolean => {
      // POS contract (verified against android-pos: TsrModifierManagerImpl.
      // areRequiredNestedSatisfied + TsrMenuFragment.checkForMinSelectionModifiers):
      // a REQUIRED child is always enforced, even untouched — the parent cannot
      // override it. An OPTIONAL child's own Min applies only once it is engaged
      // (has any selection in its subtree); the parent's engaged-children
      // Min/Max decide whether it must be engaged at all.
      if (isChild && getEffectiveModType(mod) !== 'Required' && subtreeSelectionCount(mod) === 0) return true;
      const children = getChildModifiers(mod);
      if (children.length > 0) {
        // A nested container's own Min/Max constrain how many child modifiers
        // the guest engages with (engaged = any selection in the child's
        // subtree). Children keep their own internal option rules below.
        const selectable = children.filter((c) => subtreeHasOptions(c));
        if (selectable.length > 0) {
          const engaged = selectable.filter((c) => subtreeSelectionCount(c) > 0).length;
          const minEngaged = isChild
            ? mod.minSelector
            : getEffectiveModType(mod) === 'Required' ? Math.max(mod.minSelector, 1) : mod.minSelector;
          const maxEngaged =
            mod.noMaxSelection || mod.maxSelector <= 0 ? Number.POSITIVE_INFINITY : mod.maxSelector;
          if (engaged < Math.min(minEngaged, selectable.length) || engaged > maxEngaged) return false;
        }
        return children.every((child) => check(child, true));
      }
      if (optionCount(mod.id) === 0) return true;
      const count = selectedOptions[mod.id]?.length ?? 0;
      // Nested children: Min is the source of truth (0 = optional, >=1 = required).
      const minReq = isChild
        ? mod.minSelector
        : getEffectiveModType(mod) === 'Required' ? Math.max(mod.minSelector, 1) : mod.minSelector;
      const maxReq = mod.noMaxSelection ? Number.POSITIVE_INFINITY : mod.maxSelector;
      return count >= minReq && count <= maxReq;
    };

    return attachedModifiers.every((mod) => check(mod));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attachedModifiers, selectedOptions, sizeModifier, sizeIsSelected, modifiers, modifierModifierOptions, modifierOptions]);

  const unitPrice = effectiveUnitPrice(item.itemPrice, selectedOptions, attachedModifiers, modifierModifierOptions);
  const linePrice = unitPrice * qty;
  const showImage = item.kioskItemImage && !imgError;

  /** One option rendered as a selectable chip (with a ± stepper for multi-qty).
   *  `blocked` = an ancestor container's engaged-children Max is reached and this
   *  branch is untouched, so its chips are greyed until a slot frees. */
  const renderOptionChip = (
    mod: Modifier,
    o: { modifierOptionId: number; option?: ModifierOption; maxQtyPerOption?: number; maxLimit: number },
    blocked = false,
  ) => {
    const { modifierOptionId, option, maxQtyPerOption = 1, maxLimit } = o;
    const surcharge = typeof maxLimit === 'number' && maxLimit > 0 ? maxLimit : 0;
    const current = selectedOptions[mod.id] ?? [];
    const isMultiQty = maxQtyPerOption !== 1;
    const count = current.filter((id) => id === modifierOptionId).length;
    const isSelected = isMultiQty ? count > 0 : current.includes(modifierOptionId);
    const name = option?.posDisplayName || option?.optionName || '';
    const priceLabel = surcharge > 0 ? (mod.isSizeModifier ? ` $${surcharge.toFixed(2)}` : ` +$${surcharge.toFixed(2)}`) : '';

    if (isMultiQty) {
      return (
        <div
          key={modifierOptionId}
          className={cn(
            'relative flex items-center gap-2 rounded-xl border px-3 py-2 text-sm font-medium transition-colors',
            isSelected ? 'border-[#ED7C69] bg-[#ED7C69]/8 text-[#ED7C69]' : 'border-black/15 bg-white text-[#242528]',
            blocked && 'opacity-40',
          )}
        >
          <span>
            {name}
            {priceLabel && <span className="tabular-nums">{priceLabel}</span>}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => decrementOption(mod, modifierOptionId)}
              disabled={count === 0 || blocked}
              className="flex h-6 w-6 items-center justify-center rounded-full border border-black/10 text-[#6B6B6B] disabled:opacity-30"
            >
              <Minus className="h-3 w-3" />
            </button>
            <span className="w-4 text-center tabular-nums">{count}</span>
            <button
              type="button"
              onClick={() => incrementOption(mod, modifierOptionId, maxQtyPerOption)}
              disabled={blocked}
              className="flex h-6 w-6 items-center justify-center rounded-full border border-black/10 text-[#6B6B6B] disabled:opacity-30"
            >
              <Plus className="h-3 w-3" />
            </button>
          </div>
          {option && <OptionNoteBadge option={option} modifier={mod} className="absolute -right-1 -top-1" />}
        </div>
      );
    }

    return (
      <div key={modifierOptionId} className="relative">
      <button
        type="button"
        disabled={blocked}
        onClick={() => toggleOption(mod, modifierOptionId)}
        className={cn(
          'rounded-xl border px-3.5 py-2 text-sm font-medium transition-colors',
          isSelected ? 'border-[#ED7C69] bg-[#ED7C69]/8 text-[#ED7C69]' : 'border-black/15 bg-white text-[#242528]',
          blocked && 'opacity-40 cursor-not-allowed',
        )}
      >
        {name}
        {priceLabel && <span className="tabular-nums">{priceLabel}</span>}
      </button>
      {option && <OptionNoteBadge option={option} modifier={mod} className="absolute -right-1 -top-1" />}
      </div>
    );
  };

  /** Pizza topping row: name + price, then Left / Whole / Right side buttons. */
  const renderPizzaRow = (
    mod: Modifier,
    o: { modifierOptionId: number; option?: ModifierOption; maxLimit: number },
  ) => {
    const { modifierOptionId, option, maxLimit } = o;
    const surcharge = typeof maxLimit === 'number' && maxLimit > 0 ? maxLimit : 0;
    const sides = pizzaSides[mod.id] ?? {};
    const current = sides[modifierOptionId];
    const atMax = current === undefined && Object.keys(sides).length >= pizzaToppingLimit(mod);
    return (
      <div
        key={modifierOptionId}
        className={cn(
          'relative flex items-center justify-between gap-3 rounded-xl border px-3 py-2 text-sm font-medium',
          current ? 'border-[#ED7C69] bg-[#ED7C69]/8 text-[#ED7C69]' : 'border-black/15 bg-white text-[#242528]',
          atMax && 'opacity-40',
        )}
      >
        <span>
          {option?.posDisplayName || option?.optionName}
          {surcharge > 0 && <span className="tabular-nums"> +${surcharge.toFixed(2)}</span>}
        </span>
        <div className="flex items-center gap-1.5">
          {PIZZA_SIDES.map((side) => (
            <button
              key={side}
              type="button"
              disabled={atMax}
              onClick={() => tapSide(mod, modifierOptionId, side)}
              aria-label={PIZZA_SIDE_LABELS[side]}
              aria-pressed={current === side}
              title={PIZZA_SIDE_LABELS[side]}
              className="disabled:cursor-not-allowed"
            >
              <PizzaSideIcon side={side} active={current === side} />
            </button>
          ))}
        </div>
        {option && <OptionNoteBadge option={option} modifier={mod} className="absolute -right-1 -top-1" />}
      </div>
    );
  };

  /** Render a modifier group (recurses into nested child groups).
   *  `blocked` = a parent container's engaged-children Max is reached and this
   *  child is untouched, so it greys out until a slot frees. */
  const renderModifier = (mod: Modifier, locked: boolean, blocked = false, isRoot = false): JSX.Element => {
    const children = getChildModifiers(mod);
    const badge = ruleBadge(mod);
    const options = getOptions(mod.id);

    return (
      <section key={mod.id} className={cn('py-4', blocked && 'opacity-60')}>
        <div className="mb-1 flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-base font-bold text-[#242528]">
            {mod.posDisplayName || mod.modifierName}
            <ModifierNoteBadge modifier={mod} />
          </h3>
          <span className={cn('rounded-full px-3 py-1 text-xs font-semibold', badge.className)}>{badge.label}</span>
        </div>
        {!locked && <p className="mb-3 text-sm font-medium text-[#ED7C69]">{selectionHint(mod)}</p>}

        {locked ? (
          <p className="text-sm text-[#9A9A9A]">Select a size first to unlock.</p>
        ) : children.length > 0 ? (
          (() => {
            // This container's Min/Max apply to how many children the guest
            // engages: at Max, untouched children grey out until a slot frees.
            const engagedIds = new Set(
              children.filter((c) => subtreeSelectionCount(c) > 0).map((c) => c.id),
            );
            const maxEngaged =
              mod.noMaxSelection || mod.maxSelector <= 0 ? Number.POSITIVE_INFINITY : mod.maxSelector;
            const atMaxEngaged = engagedIds.size >= maxEngaged;
            return (
              <div className="space-y-3">
                {children.map((child) =>
                  renderModifier(child, false, blocked || (atMaxEngaged && !engagedIds.has(child.id))),
                )}
              </div>
            );
          })()
        ) : options.length === 0 ? (
          <p className="text-sm text-[#9A9A9A]">No options defined</p>
        ) : isPizzaGroup(mod, isRoot) ? (
          <div className="space-y-2">{options.map((o) => renderPizzaRow(mod, o))}</div>
        ) : (
          <div className="flex flex-wrap gap-2">{options.map((o) => renderOptionChip(mod, o, blocked))}</div>
        )}
      </section>
    );
  };

  return (
    <div className="flex h-full flex-col bg-[#FAFAFA]">
      {/* Header: Go back */}
      <div className="flex shrink-0 items-center border-b border-black/5 bg-white px-4 py-3">
        <button
          type="button"
          onClick={onBack}
          className="flex items-center gap-1 text-sm font-semibold text-[#ED7C69]"
        >
          <ChevronLeft className="h-5 w-5" />
          Go back
        </button>
      </div>

      {/* Size prompt */}
      {sizeModifier && !sizeIsSelected && (
        <div className="shrink-0 bg-[#ED7C69]/10 px-4 py-2 text-center text-sm font-medium text-[#ED7C69]">
          Select a size to unlock the rest
        </div>
      )}

      {/* Scroll body: hero + modifier groups */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4">
        {/* Hero: centered image, name, price */}
        <div className="flex flex-col items-center gap-2 pb-2 pt-5">
          <div className="aspect-square w-44 overflow-hidden rounded-2xl bg-[#F1F1F1]">
            {showImage ? (
              <img
                src={item.kioskItemImage}
                alt={item.itemName}
                className="h-full w-full object-cover"
                onError={() => setImgError(true)}
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-[#C9C9C9]">
                <UtensilsCrossed className="h-12 w-12" />
              </div>
            )}
          </div>
          <h2 className="text-center text-xl font-bold text-[#242528]">
            {item.posDisplayName || item.itemName}
          </h2>
          <p className="text-lg font-bold tabular-nums text-[#ED7C69]">${unitPrice.toFixed(2)}</p>
        </div>

        {attachedModifiers.length === 0 ? (
          item.itemDescription ? (
            <p className="pb-6 text-center text-sm text-[#6B6B6B]">{item.itemDescription}</p>
          ) : (
            <p className="pb-6 text-center text-sm text-[#9A9A9A]">
              Tap “Add to cart” to add this item to your order.
            </p>
          )
        ) : (
          <div className="divide-y divide-black/5 pb-4">
            {attachedModifiers.map((mod) =>
              renderModifier(mod, !mod.isSizeModifier && !sizeIsSelected && sizeModifier !== null, false, true),
            )}
          </div>
        )}

        {/* Quantity */}
        <div className="flex items-center justify-between border-t border-black/5 py-4">
          <h3 className="text-base font-bold text-[#242528]">Quantity</h3>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setQty((q) => Math.max(1, q - 1))}
              className="flex h-9 w-9 items-center justify-center rounded-full border border-black/15 text-[#6B6B6B]"
            >
              <Minus className="h-4 w-4" />
            </button>
            <span className="w-6 text-center text-base font-semibold tabular-nums text-[#242528]">{qty}</span>
            <button
              type="button"
              onClick={() => setQty((q) => q + 1)}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-[#ED7C69] text-white"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Footer: View cart + Add to cart */}
      <div className="flex shrink-0 items-center gap-3 border-t border-black/5 bg-white px-4 py-4">
        <button
          type="button"
          onClick={onViewCart}
          className="rounded-2xl border border-[#ED7C69] px-5 py-3 text-sm font-semibold text-[#ED7C69] transition-colors hover:bg-[#ED7C69]/5"
        >
          View cart{cartCount > 0 ? ` (${cartCount})` : ''}
        </button>
        <button
          type="button"
          disabled={!canAddToCart}
          onClick={() => canAddToCart && onAddToCart(item, selectedOptions, qty, pizzaSides)}
          className={cn(
            'flex flex-1 items-center justify-center gap-1 rounded-2xl px-5 py-3 text-base font-semibold text-white transition-colors',
            canAddToCart ? 'bg-[#ED7C69] hover:bg-[#E06A55]' : 'cursor-not-allowed bg-[#D9D9D9]',
          )}
        >
          <span>{initialSelectedOptions !== undefined ? 'Update cart' : 'Add to cart'}</span>
          <span className="tabular-nums">(${linePrice.toFixed(2)})</span>
        </button>
      </div>
    </div>
  );
}

/** Pizza outline with the chosen half (or all of it) filled — the kiosk's side icons. */
function PizzaSideIcon({ side, active }: { side: PizzaSide; active: boolean }) {
  const fill = active ? '#ED7C69' : '#D9D9D9';
  return (
    <svg viewBox="0 0 24 24" className="h-7 w-7" aria-hidden>
      <circle cx="12" cy="12" r="10" fill="none" stroke={active ? '#ED7C69' : '#B7B7B7'} strokeWidth="1.5" />
      {side === 'whole' ? (
        <circle cx="12" cy="12" r="7.5" fill={fill} />
      ) : (
        <path d={side === 'left' ? 'M12 4.5a7.5 7.5 0 0 0 0 15z' : 'M12 4.5a7.5 7.5 0 0 1 0 15z'} fill={fill} />
      )}
    </svg>
  );
}
