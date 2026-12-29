import { useMemo, useRef, useState, type ReactNode } from 'react';
import { useMenuStore } from '@/store/menuStore';
import { Check, ClipboardList, MessageSquareText, PlusCircle, SlidersHorizontal } from 'lucide-react';
import type { Item, Modifier, ModifierModifierOption, ModifierOption } from '@/types/menu';
import { ModifierNoteBadge, OptionNoteBadge } from '@/contexts/ShareFeedbackContext';
import {
  PIZZA_SIDES,
  PIZZA_SIDE_LABELS,
  isPizzaGroup,
  pickPizzaSide,
  pizzaSelectedIds,
  pizzaToppingLimit,
  removePizzaTopping,
  seedPizzaSides,
  type PizzaSelections,
  type PizzaSide,
} from '@/lib/pizza';
import {
  getEffectiveModType,
  buildInitialModifierState,
  getChildModifiersForInit,
  filterRootItemModifiers,
  SPECIAL_REQUEST_MAX,
} from '../pos-preview/ModifierPanel';
import { K, dp, footerButton, kioskMoney, kioskUnitPrice } from './kioskTheme';
import { KButton, KFooter, KGoBack, KImage, KQtyButton, KSmallQty, PizzaIcon } from './kioskUi';

interface KioskCustomizeScreenProps {
  item: Item;
  initialSelectedOptions?: Record<number, number[]>;
  initialQty?: number;
  initialPizzaSides?: PizzaSelections;
  initialSpecialRequest?: string;
  /** Preview setting: list optional groups on the item screen too, not only behind "Customize item". */
  showOptional: boolean;
  cartLineCount: number;
  onAddToCart: (
    item: Item,
    selectedOptions: Record<number, number[]>,
    qty: number,
    pizzaSides: PizzaSelections,
    specialRequest: string,
  ) => void;
  onViewCart: () => void;
  onBack: () => void;
}

type OptionRow = ModifierModifierOption & { option?: ModifierOption };

/** Customize screen tabs (`ItemCustomizeActivity.kt:464`). */
const CUSTOMIZE_TABS = [
  { label: 'Required', Icon: ClipboardList },
  { label: 'Optional', Icon: SlidersHorizontal },
  { label: 'Add ons', Icon: PlusCircle },
  { label: 'Request', Icon: MessageSquareText },
] as const;

const NO_CAP = Number.POSITIVE_INFINITY;
const capOf = (mod: Modifier) => (mod.noMaxSelection || mod.maxSelector <= 0 ? NO_CAP : mod.maxSelector);
const isRequiredGroup = (mod: Modifier) => getEffectiveModType(mod) === 'Required';

/**
 * Kiosk item screen (`ui/main/ModifierViewActivity.kt`, `res/layout/activity_modifier_view.xml`):
 * image, name, description, price, "Customize item", quantity, and the item's REQUIRED modifier
 * groups (`:893-905`), plus the optional ones when `showOptional` is on. Optional groups live behind "Customize item"
 * (`ItemCustomizeActivity.kt`): Required / Optional / Add ons / Request tabs, then one tab per
 * group. Group rows, option rows and pizza rows follow `adapters/modifier/ModifierGroupAdapter.kt`
 * and `ModifiersAdapter.kt`; prices add up as in `ModifierViewActivity.kt:967`.
 */
export function KioskCustomizeScreen({
  item,
  initialSelectedOptions,
  initialQty,
  initialPizzaSides,
  initialSpecialRequest = '',
  showOptional,
  cartLineCount,
  onAddToCart,
  onViewCart,
  onBack,
}: KioskCustomizeScreenProps) {
  const { itemModifiers, modifiers, modifierModifierOptions, modifierOptions, allergens, tags } = useMenuStore();
  const isUpdate = initialSelectedOptions !== undefined;

  const attachedModifiers = useMemo(() => {
    const raw = itemModifiers
      .filter((im) => im.itemId === item.id)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((im) => modifiers.find((m) => m.id === im.modifierId))
      .filter((m): m is Modifier => m !== undefined);
    return filterRootItemModifiers(raw, modifiers);
  }, [itemModifiers, item.id, modifiers]);
  const requiredGroups = attachedModifiers.filter(isRequiredGroup);
  const optionalGroups = attachedModifiers.filter((m) => !isRequiredGroup(m));

  const getChildren = (mod: Modifier) => getChildModifiersForInit(mod, modifiers);

  /** Options for a modifier: primary join-table path, fallback to parentModifierId. */
  const getOptions = (modifierId: number): OptionRow[] => {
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

  const seedState = () => {
    const { selectedOptions: seeded } = buildInitialModifierState(
      item,
      initialSelectedOptions,
      itemModifiers,
      modifiers,
      modifierModifierOptions,
      modifierOptions,
    );
    const sides: PizzaSelections = {};
    for (const mod of attachedModifiers) {
      if (!isPizzaGroup(mod, true)) continue;
      const children = getChildren(mod);
      if (children.length === 0) {
        sides[mod.id] = seedPizzaSides(seeded[mod.id] ?? [], initialPizzaSides?.[mod.id]);
      } else {
        for (const c of children) sides[c.id] = seedPizzaSides(seeded[c.id] ?? [], initialPizzaSides?.[c.id]);
      }
    }
    return { seeded, sides };
  };
  const [initial] = useState(seedState);
  const [selectedOptions, setSelectedOptions] = useState<Record<number, number[]>>(initial.seeded);
  const [pizzaSides, setPizzaSides] = useState<PizzaSelections>(initial.sides);
  /** Pizza rows whose three side icons are showing (`${modifierId}:${optionId}` or `n:${childId}`). */
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  /** Nested pizza rows: the side picked before an option (`ModifiersAdapter.kt:541`). */
  const [pendingSide, setPendingSide] = useState<Record<number, PizzaSide>>({});

  const qtyMin = item.orderQuantityLimit && item.minLimit > 0 ? item.minLimit : 1;
  const qtyMax = item.noMaxLimit || !item.orderQuantityLimit || item.maxLimit <= 0 ? NO_CAP : item.maxLimit;
  const [qty, setQty] = useState(() => initialQty ?? 1);
  const [specialRequest, setSpecialRequest] = useState(initialSpecialRequest);

  const [view, setView] = useState<'detail' | 'customize'>('detail');
  const [customizeTab, setCustomizeTab] = useState(0);
  const [groupTab, setGroupTab] = useState(0);
  const [highlightId, setHighlightId] = useState<number | null>(null);
  const groupRefs = useRef<Record<number, HTMLDivElement | null>>({});

  // ── Counting ──
  const optionCount = (modId: number) => selectedOptions[modId]?.length ?? 0;
  /** Options picked in a group, nested modifiers included (`ModifierGroupAdapter.kt:62`). */
  const groupCount = (mod: Modifier): number => {
    const children = getChildren(mod);
    return children.length > 0 ? children.reduce((n, c) => n + optionCount(c.id), 0) : optionCount(mod.id);
  };
  /** Kiosk: a required group is done at minSelector picks (`ModifierViewActivity.kt:635`). */
  const firstMissingRequired = requiredGroups.find((mod) => groupCount(mod) < mod.minSelector) ?? null;
  const requiredDone = firstMissingRequired === null;

  const unitPrice = kioskUnitPrice(item.itemPrice, selectedOptions, modifierModifierOptions);
  const linePrice = unitPrice * qty;

  // ── Selection handlers ──
  const setOptions = (modId: number, ids: number[]) => setSelectedOptions((prev) => ({ ...prev, [modId]: ids }));

  /** Checkbox rows: Add (if the group has room) / Remove (`ModifiersAdapter.kt:775`). */
  const addOption = (mod: Modifier, optionId: number) => {
    const current = selectedOptions[mod.id] ?? [];
    if (current.includes(optionId) || current.length >= capOf(mod)) return;
    setOptions(mod.id, [...current, optionId]);
  };
  const removeOption = (modId: number, optionId: number) =>
    setOptions(modId, (selectedOptions[modId] ?? []).filter((id) => id !== optionId));

  /** Quantity rows (`ModifiersAdapter.kt:938`): group max counts every unit. */
  const incrementOption = (mod: Modifier, optionId: number, perOption: number) => {
    const current = selectedOptions[mod.id] ?? [];
    const count = current.filter((id) => id === optionId).length;
    if ((perOption > 0 && count >= perOption) || current.length >= capOf(mod)) return;
    setOptions(mod.id, [...current, optionId]);
  };
  const decrementOption = (modId: number, optionId: number) => {
    const current = selectedOptions[modId] ?? [];
    const idx = current.lastIndexOf(optionId);
    if (idx === -1) return;
    const next = [...current];
    next.splice(idx, 1);
    setOptions(modId, next);
  };

  /** Nested chips (`PizzaNestedModifierAdapter.kt:68`): one option per nested modifier, tap again to clear. */
  const tapNestedChip = (child: Modifier, optionId: number) => {
    const current = selectedOptions[child.id] ?? [];
    setOptions(child.id, current[0] === optionId ? [] : [optionId]);
  };

  /** Flat pizza group: tap a side icon. */
  const tapPizzaSide = (mod: Modifier, optionId: number, side: PizzaSide) => {
    const next = pickPizzaSide(pizzaSides[mod.id] ?? {}, optionId, side, pizzaToppingLimit(mod));
    setPizzaSides((prev) => ({ ...prev, [mod.id]: next }));
    setOptions(mod.id, pizzaSelectedIds(next, getOptions(mod.id).map((o) => o.modifierOptionId)));
  };
  const removePizza = (mod: Modifier, optionId: number) => {
    const next = removePizzaTopping(pizzaSides[mod.id] ?? {}, optionId);
    setPizzaSides((prev) => ({ ...prev, [mod.id]: next }));
    setOptions(mod.id, pizzaSelectedIds(next, getOptions(mod.id).map((o) => o.modifierOptionId)));
    setExpanded((prev) => {
      const s = new Set(prev);
      s.delete(`${mod.id}:${optionId}`);
      return s;
    });
  };

  /** Nested pizza group: pick an option of a nested modifier on the side chosen first. */
  const pickNestedPizzaOption = (child: Modifier, optionId: number) => {
    const side = pendingSide[child.id] ?? pizzaSides[child.id]?.[(selectedOptions[child.id] ?? [])[0]] ?? 'full';
    setPizzaSides((prev) => ({ ...prev, [child.id]: { [optionId]: side } }));
    setOptions(child.id, [optionId]);
  };
  const removeNestedPizza = (child: Modifier) => {
    setPizzaSides((prev) => ({ ...prev, [child.id]: {} }));
    setOptions(child.id, []);
    setPendingSide((prev) => {
      const next = { ...prev };
      delete next[child.id];
      return next;
    });
    setExpanded((prev) => {
      const s = new Set(prev);
      s.delete(`n:${child.id}`);
      return s;
    });
  };

  const expand = (key: string) => setExpanded((prev) => new Set(prev).add(key));

  // ── Add to cart ──
  const submit = () => {
    if (!requiredDone && firstMissingRequired) {
      // ModifierViewActivity.kt:581 — scroll to and tint the first required group with no picks.
      setHighlightId(firstMissingRequired.id);
      if (view === 'customize') {
        setCustomizeTab(0);
        setGroupTab(Math.max(0, requiredGroups.indexOf(firstMissingRequired)));
      } else {
        groupRefs.current[firstMissingRequired.id]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      return;
    }
    onAddToCart(item, selectedOptions, qty, pizzaSides, specialRequest.trim());
  };

  /** Opening tab (`ItemCustomizeActivity.kt:145-157`). */
  const openCustomize = () => {
    let tab: number;
    if (requiredGroups.length > 0) tab = requiredDone ? 1 : 0;
    else if (optionalGroups.length > 0) tab = 1;
    else if (item.addonIds?.trim()) tab = 2;
    else tab = 3;
    setCustomizeTab(tab);
    setGroupTab(0);
    setView('customize');
  };

  const clearChanges = () => {
    setSelectedOptions({});
    setPizzaSides({});
    setExpanded(new Set());
    setPendingSide({});
    setSpecialRequest('');
    setQty(1);
  };

  // ── Rows ──
  const optionName = (o: OptionRow) => o.option?.optionName ?? '';
  const inStock = (o: OptionRow) => o.option?.isStockAvailable !== false;

  /** Name + price block, left 53.4% of the row (`layout_modifier_checkbox_row.xml`). */
  const nameAndPrice = (o: OptionRow, priceText: string | null, muted: boolean) => (
    <div className="flex min-w-0 items-center" style={{ width: '53.4%' }}>
      <span
        className="min-w-0 flex-1 truncate"
        style={{ marginRight: dp(8), color: inStock(o) ? K.black : K.disableQty }}
      >
        {optionName(o)}
        {!inStock(o) && ' (Out of stock)'}
      </span>
      {priceText && (
        <span
          className="shrink-0 tabular-nums"
          style={{ marginRight: dp(15), color: !inStock(o) || muted ? K.disabledEdge : K.snack }}
        >
          {priceText}
        </span>
      )}
    </div>
  );

  const removeLink = (onClick: () => void) => (
    <button type="button" onClick={onClick} style={{ color: K.primary }}>
      Remove
    </button>
  );

  const optionBadge = (mod: Modifier, o: OptionRow) =>
    o.option && (
      <OptionNoteBadge option={o.option} modifier={mod} tone="light" className="ml-2" />
    );

  const checkboxRow = (mod: Modifier, o: OptionRow) => {
    const current = selectedOptions[mod.id] ?? [];
    const selected = current.includes(o.modifierOptionId);
    const full = !selected && current.length >= capOf(mod);
    const blocked = full || !inStock(o);
    return (
      <div key={o.modifierOptionId} className="relative flex items-center" style={{ height: dp(43), margin: `${dp(5)} 0` }}>
        {nameAndPrice(o, o.maxLimit ? `$${kioskMoney(o.maxLimit)}` : null, full)}
        <div style={{ width: '11.7%', height: '100%' }}>
          {selected ? (
            <span
              className="flex h-full w-full items-center justify-center"
              style={{ borderRadius: dp(5), boxShadow: `inset 0 0 0 ${dp(1)} ${K.primary}`, color: K.primary }}
            >
              <Check style={{ width: dp(26), height: dp(26) }} />
            </span>
          ) : (
            <button
              type="button"
              disabled={blocked}
              onClick={() => addOption(mod, o.modifierOptionId)}
              className="h-full w-full disabled:cursor-not-allowed"
              style={{
                borderRadius: dp(5),
                boxShadow: `inset 0 0 0 ${dp(1)} ${blocked ? K.disabledEdge : K.snack}`,
                color: blocked ? K.disabledEdge : K.snack,
              }}
            >
              Add
            </button>
          )}
        </div>
        <div className="flex items-center" style={{ width: '15.5%' }}>
          {optionBadge(mod, o)}
        </div>
        {selected && removeLink(() => removeOption(mod.id, o.modifierOptionId))}
      </div>
    );
  };

  const quantityRow = (mod: Modifier, o: OptionRow) => {
    const current = selectedOptions[mod.id] ?? [];
    const count = current.filter((id) => id === o.modifierOptionId).length;
    const perOption = o.maxQtyPerOption ?? 1;
    const canAdd = inStock(o) && current.length < capOf(mod) && !(perOption > 0 && count >= perOption);
    const priceText = o.maxLimit ? (count > 0 ? `+$${kioskMoney(o.maxLimit * count)}` : `$${kioskMoney(o.maxLimit)}`) : null;
    return (
      <div key={o.modifierOptionId} className="relative flex items-center" style={{ height: dp(43) }}>
        {nameAndPrice(o, priceText, false)}
        <div className="flex items-center" style={{ width: '27.4%' }}>
          <KSmallQty
            kind="minus"
            disabled={count === 0}
            onClick={() => decrementOption(mod.id, o.modifierOptionId)}
            label={`Fewer ${optionName(o)}`}
          />
          <span className="text-center tabular-nums" style={{ width: dp(40) }}>
            {count}
          </span>
          <KSmallQty
            kind="plus"
            disabled={!canAdd}
            onClick={() => incrementOption(mod, o.modifierOptionId, perOption)}
            label={`More ${optionName(o)}`}
          />
          {optionBadge(mod, o)}
        </div>
        {count > 0 && removeLink(() => setOptions(mod.id, current.filter((id) => id !== o.modifierOptionId)))}
      </div>
    );
  };

  /** The three side icons (left 25dp, whole 40dp, right 25dp; `layout_pizza_selection.xml`). */
  const sideIcons = (chosen: PizzaSide | undefined, onPick: (side: PizzaSide) => void, inert: boolean) => (
    <div className="flex h-full items-center">
      {PIZZA_SIDES.map((side) => (
        <button
          key={side}
          type="button"
          onClick={() => onPick(side)}
          aria-label={PIZZA_SIDE_LABELS[side]}
          aria-pressed={chosen === side}
          className={inert ? 'cursor-default' : undefined}
          style={{ width: dp(side === 'full' ? 40 : 25), height: dp(40), padding: dp(4) }}
        >
          <PizzaIcon side={side} filled={chosen === side} />
        </button>
      ))}
    </div>
  );

  const wholeIconButton = (onClick: () => void, disabled: boolean, label: string) => (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className="disabled:cursor-not-allowed"
      style={{ width: dp(40), height: dp(40), padding: dp(4) }}
    >
      <PizzaIcon side="full" filled={false} />
    </button>
  );

  const pizzaRow = (mod: Modifier, o: OptionRow) => {
    const sides = pizzaSides[mod.id] ?? {};
    const chosen = sides[o.modifierOptionId];
    const full = Object.keys(sides).length >= pizzaToppingLimit(mod);
    const key = `${mod.id}:${o.modifierOptionId}`;
    const open = chosen !== undefined || expanded.has(key);
    return (
      <div key={o.modifierOptionId} className="relative flex items-center" style={{ height: dp(43) }}>
        {nameAndPrice(o, o.maxLimit ? `$${kioskMoney(o.maxLimit)}` : null, false)}
        <div className="flex items-center" style={{ width: '20.6%', height: '100%' }}>
          {open
            ? sideIcons(chosen, (side) => inStock(o) && tapPizzaSide(mod, o.modifierOptionId, side), chosen !== undefined || full)
            : wholeIconButton(() => inStock(o) && expand(key), full, `Choose a side for ${optionName(o)}`)}
          {optionBadge(mod, o)}
        </div>
        {chosen !== undefined && removeLink(() => removePizza(mod, o.modifierOptionId))}
      </div>
    );
  };

  /** Outlined option chip (`layout_radio_item_row.xml`, `PizzaNestedModifierAdapter.kt:86`). */
  const chip = (mod: Modifier, o: OptionRow, selected: boolean, blocked: boolean, onTap: () => void) => {
    const color = !inStock(o) ? K.disableQty : selected ? K.primary : K.snack;
    return (
      <div key={o.modifierOptionId} className="relative" style={{ margin: dp(6) }}>
        <button
          type="button"
          onClick={() => !blocked && inStock(o) && onTap()}
          className={blocked || !inStock(o) ? 'cursor-not-allowed' : undefined}
          style={{
            borderRadius: dp(5),
            boxShadow: `inset 0 0 0 ${dp(1)} ${color}`,
            padding: `${dp(5)} ${dp(15)}`,
            color: !inStock(o) ? K.disableQty : selected ? K.primary : K.dullBlack,
            opacity: blocked && !selected ? 0.5 : 1,
          }}
        >
          {optionName(o)}
          {!inStock(o) && ' (Out of Stock)'}
          {o.maxLimit ? ` $${kioskMoney(o.maxLimit)}` : ''}
        </button>
        {o.option && <OptionNoteBadge option={o.option} modifier={mod} tone="light" className="absolute -right-2 -top-2" />}
      </div>
    );
  };

  /** Nested modifier row: name, then its options as chips (`nested_modifier_row.xml`). */
  const nestedRow = (parent: Modifier, child: Modifier) => {
    const engaged = getChildren(parent).filter((c) => optionCount(c.id) > 0).length;
    const touched = optionCount(child.id) > 0;
    const blocked = !touched && engaged >= capOf(parent);
    const current = selectedOptions[child.id] ?? [];
    return (
      <div key={child.id} style={{ margin: dp(6) }}>
        <div className="flex items-center" style={{ gap: dp(8) }}>
          <span>{child.modifierName}</span>
          <ModifierNoteBadge modifier={child} tone="light" />
        </div>
        <div className="flex flex-wrap" style={{ margin: `0 ${dp(8)}` }}>
          {getOptions(child.id).map((o) =>
            chip(child, o, current.includes(o.modifierOptionId), blocked, () => tapNestedChip(child, o.modifierOptionId)),
          )}
        </div>
      </div>
    );
  };

  /** Nested pizza row (`layout_pizza_nested_modifiers.xml`): side first, then the option chips. */
  const nestedPizzaRow = (parent: Modifier, child: Modifier) => {
    const engaged = getChildren(parent).filter((c) => optionCount(c.id) > 0).length;
    const picked = (selectedOptions[child.id] ?? [])[0];
    const pickedSide = picked !== undefined ? pizzaSides[child.id]?.[picked] : undefined;
    const full = picked === undefined && engaged >= pizzaToppingLimit(parent);
    const key = `n:${child.id}`;
    const open = picked !== undefined || expanded.has(key);
    const side = pickedSide ?? pendingSide[child.id];
    return (
      <div key={child.id}>
        <div className="relative flex items-center" style={{ minHeight: dp(43) }}>
          <div className="flex min-w-0 items-center" style={{ width: '53.4%', gap: dp(8) }}>
            <span className="truncate">{child.modifierName}</span>
            <ModifierNoteBadge modifier={child} tone="light" />
          </div>
          <div style={{ width: '20.6%', height: dp(43) }}>
            {open
              ? sideIcons(
                  side,
                  (s) => !full && picked === undefined && setPendingSide((prev) => ({ ...prev, [child.id]: s })),
                  picked !== undefined || full,
                )
              : wholeIconButton(() => expand(key), full, `Choose a side for ${child.modifierName}`)}
          </div>
          {picked !== undefined && removeLink(() => removeNestedPizza(child))}
        </div>
        {side !== undefined && (
          <div className="flex flex-wrap" style={{ margin: `0 ${dp(8)}` }}>
            {getOptions(child.id).map((o) =>
              chip(child, o, picked === o.modifierOptionId, full, () => pickNestedPizzaOption(child, o.modifierOptionId)),
            )}
          </div>
        )}
      </div>
    );
  };

  /** Helper line under a group name (`ModifierGroupAdapter.kt:75-104`). */
  const helperText = (mod: Modifier): string => {
    const children = getChildren(mod);
    if (isRequiredGroup(mod)) {
      if (mod.maxSelector === mod.minSelector) return `Select any ${mod.minSelector}`;
      if (mod.noMaxSelection) return `Select at least ${mod.minSelector}`;
      return `Select between ${mod.minSelector} and ${mod.maxSelector}`;
    }
    if (mod.multiSelect && children.length === 0) {
      return mod.noMaxSelection ? 'Select up to your choice' : `Select up to ${mod.maxSelector}`;
    }
    const choices = children.length > 0 ? children.length : getOptions(mod.id).length;
    return choices === mod.maxSelector ? 'Select up to your choice' : `Select up to ${mod.maxSelector}`;
  };

  /** One modifier group (`layout_modifier_group_row.xml`). */
  const groupRow = (mod: Modifier) => {
    const required = isRequiredGroup(mod);
    const count = groupCount(mod);
    const done = count >= (required ? mod.minSelector : capOf(mod));
    const badgeColor = done ? K.complete : required ? K.red : K.grey;
    const children = getChildren(mod);
    const pizza = isPizzaGroup(mod, true);
    const options = getOptions(mod.id);
    let rows: ReactNode;
    if (children.length > 0) {
      rows = children.map((c) => (pizza ? nestedPizzaRow(mod, c) : nestedRow(mod, c)));
    } else if (options.length === 0) {
      rows = <p style={{ color: K.grey }}>No options defined</p>;
    } else if (pizza) {
      rows = options.map((o) => pizzaRow(mod, o));
    } else if (mod.multiSelect) {
      rows = options.map((o) => quantityRow(mod, o));
    } else {
      rows = options.map((o) => checkboxRow(mod, o));
    }
    return (
      <div
        key={mod.id}
        ref={(el) => (groupRefs.current[mod.id] = el)}
        style={{ padding: `${dp(20)} ${dp(28)}`, background: highlightId === mod.id ? K.missing : K.white }}
      >
        <div className="flex items-center justify-between" style={{ gap: dp(12) }}>
          <div className="min-w-0">
            <div className="flex items-center" style={{ gap: dp(8), fontWeight: 500, color: K.dullBlack }}>
              <span className="truncate">{[mod.prefix, mod.modifierName].filter(Boolean).join(' ')}</span>
              <ModifierNoteBadge modifier={mod} tone="light" />
            </div>
            <div style={{ color: K.helper }}>{helperText(mod)}</div>
          </div>
          <span
            className="shrink-0"
            style={{ background: badgeColor, color: K.white, borderRadius: dp(50), padding: `${dp(3)} ${dp(15)}` }}
          >
            {required ? 'Required' : 'Optional'}
          </span>
        </div>
        <div style={{ marginTop: dp(10) }}>{rows}</div>
      </div>
    );
  };

  /** Special instructions (`fragment_special_request.xml`). */
  const specialRequestBox = (
    <label className="block" style={{ padding: `${dp(20)} ${dp(28)}` }}>
      <span className="flex items-end justify-between">
        <span style={{ fontWeight: 500 }}>Special instructions</span>
        <span className="tabular-nums" style={{ fontSize: dp(12) }}>
          {specialRequest.length}/{SPECIAL_REQUEST_MAX}
        </span>
      </span>
      <textarea
        value={specialRequest}
        onChange={(e) => setSpecialRequest(e.target.value)}
        maxLength={SPECIAL_REQUEST_MAX}
        placeholder="Extra charges may apply. We’ll try our best to honor your request but the order can be processed without it."
        className="block w-full resize-none focus:outline-none"
        style={{
          marginTop: dp(12),
          height: dp(120),
          padding: dp(12),
          fontSize: dp(14),
          background: K.white,
          borderRadius: dp(8),
          border: `${dp(1)} solid ${K.disabledEdge}`,
        }}
      />
    </label>
  );

  // ── Footer ──
  const footer = (
    <KFooter
      left={
        <KButton variant="outline" onClick={onViewCart} style={footerButton}>
          View cart ({cartLineCount})
        </KButton>
      }
      right={
        <KButton variant="primary" dimmed={!requiredDone || item.stockStatus !== 'inStock'} onClick={submit} style={footerButton}>
          {isUpdate ? 'Update cart' : 'Add to cart'} (${kioskMoney(linePrice)})
        </KButton>
      }
    />
  );

  // ── Customize screen (ItemCustomizeActivity) ──
  if (view === 'customize') {
    const tabEnabled = [
      requiredGroups.length > 0,
      optionalGroups.length > 0,
      !!item.addonIds?.trim(),
      item.isSpecialRequest,
    ];
    const groups = customizeTab === 0 ? requiredGroups : customizeTab === 1 ? optionalGroups : [];
    const activeGroup = groups[Math.min(groupTab, groups.length - 1)];
    return (
      <div className="flex h-full min-h-0 flex-col" style={{ background: K.screen }}>
        <KGoBack onClick={() => setView('detail')} />
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="flex items-center" style={{ margin: `${dp(10)} ${dp(29)} 0 ${dp(17)}`, gap: dp(10) }}>
            <KImage src={item.kioskItemImage} alt={item.itemName} fit="contain" style={{ width: dp(80), height: dp(80) }} />
            <div className="min-w-0 flex-1" style={{ margin: `0 ${dp(10)}` }}>
              <div style={{ fontSize: dp(20), fontWeight: 500 }}>Customize</div>
              <div className="truncate" style={{ fontSize: dp(18), marginTop: dp(5) }}>
                {item.itemName}
              </div>
            </div>
            {customizeTab <= 1 && (
              <KButton variant="outline" onClick={clearChanges}>
                Clear changes
              </KButton>
            )}
          </div>

          {/* Required / Optional / Add ons / Request (`item_customize_modifier.xml`) */}
          <div className="flex justify-center" style={{ margin: `${dp(32)} ${dp(40)} 0` }}>
            {CUSTOMIZE_TABS.map(({ label, Icon }, i) => {
              const color = !tabEnabled[i] ? K.grey : customizeTab === i ? K.primary : K.black;
              return (
                <button
                  key={label}
                  type="button"
                  disabled={!tabEnabled[i]}
                  onClick={() => {
                    setCustomizeTab(i);
                    setGroupTab(0);
                  }}
                  className="flex flex-col items-center disabled:cursor-not-allowed"
                  style={{ padding: `0 ${dp(24)}`, color }}
                >
                  <Icon style={{ width: dp(40), height: dp(40) }} strokeWidth={1.6} />
                  <span style={{ marginTop: dp(8) }}>{label}</span>
                </button>
              );
            })}
          </div>

          <div style={{ margin: `${dp(30)} ${dp(25)} 0` }}>
            {customizeTab === 3 ? (
              specialRequestBox
            ) : customizeTab === 2 ? (
              <p className="text-center" style={{ color: K.grey, padding: dp(40) }}>
                Add-on items aren’t shown in this preview.
              </p>
            ) : groups.length === 0 ? null : (
              <>
                {/* One tab per group (`fragment_optional_modifier.xml` TabLayout) */}
                <div
                  className="flex overflow-x-auto"
                  style={{ background: K.screen, borderBottom: `${dp(2)} solid ${K.tabEdge}`, scrollbarWidth: 'none' }}
                >
                  {groups.map((g, i) => {
                    const active = g === activeGroup;
                    return (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => setGroupTab(i)}
                        className="shrink-0 whitespace-nowrap"
                        style={{
                          padding: `${dp(12)} ${dp(16)}`,
                          fontSize: dp(13),
                          fontWeight: 500,
                          color: active ? K.primary : K.black,
                          boxShadow: active ? `inset 0 ${dp(-3)} 0 ${K.primary}` : 'none',
                        }}
                      >
                        {g.modifierName}
                      </button>
                    );
                  })}
                </div>
                {activeGroup && <div style={{ margin: `${dp(30)} ${dp(20)} ${dp(20)}` }}>{groupRow(activeGroup)}</div>}
              </>
            )}
          </div>
        </div>
        {footer}
      </div>
    );
  }

  // ── Item screen (ModifierViewActivity) ──
  const detailGroups = showOptional ? [...requiredGroups, ...optionalGroups] : requiredGroups;
  const canCustomize =
    attachedModifiers.length > 0 || item.isSpecialRequest || !!item.addonIds?.trim();
  const idList = (s: string | undefined) =>
    (s ?? '')
      .split(',')
      .map((x) => parseInt(x.trim(), 10))
      .filter((n) => !isNaN(n));
  // Allergens then tags, at most 8 (`ModifierViewActivity.kt:693`).
  const badges = [
    ...idList(item.allergenIds).map((id) => allergens.find((a) => a.id === id)?.name),
    ...idList(item.tagIds).map((id) => tags.find((t) => t.id === id)?.name),
  ]
    .filter((n): n is string => !!n)
    .slice(0, 8);

  return (
    <div className="flex h-full min-h-0 flex-col" style={{ background: K.screen }}>
      <div className="relative min-h-0 flex-1 overflow-y-auto">
        <div className="absolute left-0 top-0">
          <KGoBack onClick={onBack} />
        </div>
        {/* Image: 30–70% wide, 7–27% down the screen */}
        <div className="flex justify-center" style={{ paddingTop: dp(90) }}>
          <KImage src={item.kioskItemImage} alt={item.itemName} fit="contain" style={{ width: dp(288), height: dp(256) }} />
        </div>

        <div className="flex items-end" style={{ margin: `${dp(12)} ${dp(29)} 0 ${dp(17)}` }}>
          <div className="min-w-0 flex-1" style={{ marginLeft: dp(5) }}>
            <div className="line-clamp-2" style={{ fontSize: dp(20), fontWeight: 600 }}>
              {item.itemName}
              {item.calories ? (
                <span style={{ fontSize: dp(13), fontWeight: 400, color: K.dullBlack }}> {item.calories} cal</span>
              ) : null}
            </div>
            <div style={{ padding: `${dp(5)} 0` }}>{item.itemDescription || 'No Description.'}</div>
            <div style={{ fontSize: dp(20), fontWeight: 500 }}>${kioskMoney(item.itemPrice)}</div>
            <KButton variant="outline" disabled={!canCustomize} onClick={openCustomize} style={{ marginTop: dp(10) }}>
              Customize item
            </KButton>
          </div>
          <div className="flex shrink-0 flex-col items-center" style={{ width: dp(130), marginLeft: dp(12) }}>
            <span style={{ fontSize: dp(17), marginBottom: dp(10) }}>Quantity</span>
            <div className="flex w-full items-center justify-between">
              <KQtyButton kind="minus" size={40} disabled={qty <= qtyMin} onClick={() => setQty((q) => Math.max(qtyMin, q - 1))} label="Decrease quantity" />
              <span className="tabular-nums" style={{ fontSize: dp(17) }}>
                {qty}
              </span>
              <KQtyButton kind="plus" size={40} disabled={qty >= qtyMax} onClick={() => setQty((q) => Math.min(qtyMax, q + 1))} label="Increase quantity" />
            </div>
          </div>
        </div>

        {badges.length > 0 && (
          <div className="flex flex-wrap" style={{ margin: `${dp(14)} ${dp(17)} 0` }}>
            {badges.map((name, i) => (
              <div key={`${name}-${i}`} className="flex flex-col items-center" style={{ margin: `0 ${dp(6)}` }}>
                <span className="rounded-full" style={{ width: dp(30), height: dp(30), background: '#E4E4EA' }} aria-hidden />
                <span style={{ marginTop: dp(5) }}>{name}</span>
              </div>
            ))}
          </div>
        )}

        {(detailGroups.length > 0 || item.isSpecialRequest) && (
          <>
            <div style={{ height: dp(1), background: K.line, marginTop: dp(50) }} />
            {detailGroups.map(groupRow)}
            {item.isSpecialRequest && specialRequestBox}
          </>
        )}
        <div style={{ height: dp(20) }} />
      </div>
      {footer}
    </div>
  );
}
