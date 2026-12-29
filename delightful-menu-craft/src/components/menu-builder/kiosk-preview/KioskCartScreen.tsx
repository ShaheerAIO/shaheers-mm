import { useState } from 'react';
import { useMenuStore } from '@/store/menuStore';
import type { Item, Modifier } from '@/types/menu';
import { isPizzaGroup, pizzaToppingLabel } from '@/lib/pizza';
import { filterRootItemModifiers, getChildModifiersForInit } from '../pos-preview/ModifierPanel';
import { K, dp, footerButton, kioskMoney, kioskUnitPrice } from './kioskTheme';
import { KButton, KFooter, KGoBack, KImage, KQtyButton } from './kioskUi';
import type { CartLine } from './KioskPreview';

interface KioskCartScreenProps {
  /** "cart" = ViewCartActivity ("Your cart"); "review" = CheckoutActivity ("Review your order"). */
  variant: 'cart' | 'review';
  lines: CartLine[];
  subtotal: number;
  onBack: () => void;
  onAddMore: () => void;
  onRemove: (lineId: string) => void;
  onChangeQty: (lineId: string, qty: number) => void;
  onEditLine: (lineId: string) => void;
  /** "Empty cart" (cart) / "Cancel order" (review). */
  onSecondary: () => void;
  onCheckout: () => void;
}

interface SummaryGroup {
  name: string;
  entries: string[];
}

/**
 * Kiosk cart and order review (`res/layout/activity_view_cart.xml`, `activity_checkout.xml`,
 * rows `row_cart.xml` via `adapters/checkout/CartAdapter.kt`): line rows with an Edit strip on
 * the image, option text per group, Remove and ± on the right, a white Subtotal bar, then
 * Empty cart / Cancel order and Checkout ($x).
 */
export function KioskCartScreen({
  variant,
  lines,
  subtotal,
  onBack,
  onAddMore,
  onRemove,
  onChangeQty,
  onEditLine,
  onSecondary,
  onCheckout,
}: KioskCartScreenProps) {
  const { itemModifiers, modifiers, modifierOptions, modifierModifierOptions } = useMenuStore();
  const isReview = variant === 'review';

  /**
   * Option text per group (`utils/Extensions.kt:603`): the group name, then one line per option,
   * "2x " for repeats and "+$x.xx" when priced. Options of a nested pizza group carry their side.
   */
  const summarize = (line: CartLine): SummaryGroup[] => {
    const roots = filterRootItemModifiers(
      itemModifiers
        .filter((im) => im.itemId === line.item.id)
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((im) => modifiers.find((m) => m.id === im.modifierId))
        .filter((m): m is Modifier => m !== undefined),
      modifiers,
    );
    const entriesFor = (modId: number, withSide: boolean): string[] => {
      const ids = line.selectedOptions[modId] ?? [];
      const seen: number[] = [];
      for (const id of ids) if (!seen.includes(id)) seen.push(id);
      return seen.map((id) => {
        const mmo = modifierModifierOptions.find((m) => m.modifierId === modId && m.modifierOptionId === id);
        const option = modifierOptions.find((o) => o.id === id);
        const base = mmo?.optionDisplayName || option?.optionName || '';
        const name = withSide ? pizzaToppingLabel(base, line.pizzaSides?.[modId]?.[id]) : base;
        const n = ids.filter((x) => x === id).length;
        const price = mmo?.maxLimit ? `+$${kioskMoney(mmo.maxLimit)}` : '';
        return `${n > 1 ? `${n}x ` : ''}${name}${price}`;
      });
    };
    const groups = roots
      .map((root) => {
        const children = getChildModifiersForInit(root, modifiers);
        const nestedPizza = isPizzaGroup(root, true) && children.length > 0;
        const entries =
          children.length > 0
            ? children.flatMap((c) => entriesFor(c.id, nestedPizza))
            : entriesFor(root.id, false);
        return { name: root.modifierName, entries };
      })
      .filter((g) => g.entries.length > 0);
    // CartAdapter.kt:573
    if (line.specialRequest) groups.push({ name: 'Special Instructions', entries: [line.specialRequest] });
    return groups;
  };

  return (
    <div className="flex h-full min-h-0 flex-col" style={{ background: K.screen }}>
      <KGoBack onClick={onBack} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex items-center justify-between" style={{ margin: `${dp(isReview ? 8 : 30)} ${dp(20)} 0 ${dp(17)}` }}>
          <h2 style={{ fontSize: dp(24), fontWeight: 500 }}>
            {isReview ? 'Review your order' : `Your cart (${lines.length})`}
          </h2>
          {lines.length > 0 && (
            <button type="button" onClick={onAddMore} style={{ color: K.primary, fontSize: isReview ? dp(18) : undefined }}>
              + Add more
            </button>
          )}
        </div>

        {lines.length === 0 ? (
          <div className="flex flex-col items-center" style={{ marginTop: dp(50), gap: dp(16) }}>
            <span style={{ color: '#797979' }}>Your cart is empty</span>
            <KButton variant="primary" onClick={onAddMore} style={{ fontWeight: 500, padding: `${dp(10)} ${dp(20)}` }}>
              + Add Items
            </KButton>
          </div>
        ) : (
          <>
            <div style={{ marginTop: dp(10) }}>
              {lines.map((line) => (
                <CartRow
                  key={line.lineId}
                  line={line}
                  groups={summarize(line)}
                  lineTotal={kioskUnitPrice(line.item.itemPrice, line.selectedOptions, modifierModifierOptions) * line.qty}
                  onEdit={() => onEditLine(line.lineId)}
                  onRemove={() => onRemove(line.lineId)}
                  onChangeQty={(q) => onChangeQty(line.lineId, q)}
                />
              ))}
            </div>
            <div
              className="flex items-center justify-between"
              style={{ marginTop: dp(40), background: K.white, padding: `${dp(3)} ${dp(50)}`, color: K.dullBlack, fontWeight: 500 }}
            >
              <span style={{ fontSize: dp(20) }}>Subtotal</span>
              <span className="tabular-nums" style={{ fontSize: dp(24) }}>
                ${kioskMoney(subtotal)}
              </span>
            </div>
          </>
        )}
      </div>
      <KFooter
        left={
          <KButton variant="outline" disabled={lines.length === 0} onClick={onSecondary} style={footerButton}>
            {isReview ? 'Cancel order' : 'Empty cart'}
          </KButton>
        }
        right={
          <KButton variant="primary" disabled={lines.length === 0} onClick={onCheckout} style={footerButton}>
            Checkout (${kioskMoney(subtotal)})
          </KButton>
        }
      />
    </div>
  );
}

function CartRow({
  line,
  groups,
  lineTotal,
  onEdit,
  onRemove,
  onChangeQty,
}: {
  line: CartLine;
  groups: SummaryGroup[];
  lineTotal: number;
  onEdit: () => void;
  onRemove: () => void;
  onChangeQty: (qty: number) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const item: Item = line.item;
  const qtyMin = item.orderQuantityLimit && item.minLimit > 0 ? item.minLimit : 1;
  const qtyMax = item.noMaxLimit || !item.orderQuantityLimit || item.maxLimit <= 0 ? Number.POSITIVE_INFINITY : item.maxLimit;
  // Collapsed to 6 lines until "See more" (CartAdapter.kt:49).
  const textLines = groups.flatMap((g) => [
    { text: g.name, isGroup: true },
    ...g.entries.map((text) => ({ text, isGroup: false })),
  ]);
  const shown = expanded ? textLines : textLines.slice(0, 6);

  return (
    <div className="flex" style={{ padding: `0 ${dp(20)}`, marginTop: dp(10) }}>
      <button
        type="button"
        onClick={onEdit}
        className="relative shrink-0 overflow-hidden"
        style={{ width: dp(85), height: dp(85), marginLeft: dp(4), borderRadius: dp(10) }}
        aria-label={`Edit ${item.itemName}`}
      >
        <KImage src={item.kioskItemImage} alt={item.itemName} fit="cover" style={{ width: '100%', height: '100%' }} />
        <span
          className="absolute inset-x-0 bottom-0 text-center"
          style={{ background: 'rgba(255,255,255,0.85)', color: K.primary, borderRadius: `0 0 ${dp(8)} ${dp(8)}` }}
        >
          Edit
        </span>
      </button>

      <div className="min-w-0 flex-1" style={{ margin: `${dp(10)} 0 0 ${dp(10)}` }}>
        <div className="flex items-start justify-between" style={{ gap: dp(10) }}>
          <span className="truncate">{item.itemName}</span>
          <span className="shrink-0 tabular-nums" style={{ marginRight: dp(16) }}>
            ${kioskMoney(lineTotal)}
          </span>
        </div>
        <div className="flex items-start justify-between" style={{ gap: dp(10) }}>
          <div className="min-w-0" style={{ marginTop: dp(8) }}>
            {shown.map(({ text, isGroup }, i) => (
              <div
                key={i}
                style={{ color: isGroup ? K.snack : K.grey, fontWeight: isGroup ? 500 : 400, marginBottom: dp(12) }}
              >
                {text}
              </div>
            ))}
            {groups.length > 0 && textLines.length > 6 && (
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                style={{ color: K.primary, padding: `${dp(5)} 0` }}
              >
                {expanded ? 'See less' : 'See more'}
              </button>
            )}
          </div>
          <div className="flex shrink-0 items-center" style={{ marginRight: dp(16), gap: dp(10), marginTop: dp(4) }}>
            <button type="button" onClick={onRemove} style={{ color: K.primary, marginRight: dp(6) }}>
              Remove
            </button>
            <KQtyButton kind="minus" size={30} disabled={line.qty <= qtyMin} onClick={() => onChangeQty(line.qty - 1)} label="Decrease quantity" />
            <span className="text-center tabular-nums" style={{ minWidth: dp(24) }}>
              {line.qty}
            </span>
            <KQtyButton kind="plus" size={30} disabled={line.qty >= qtyMax} onClick={() => onChangeQty(line.qty + 1)} label="Increase quantity" />
          </div>
        </div>
      </div>
    </div>
  );
}
