import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useMenuStore } from '@/store/menuStore';
import { Upload } from 'lucide-react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import type { Item } from '@/types/menu';
import type { PizzaSelections } from '@/lib/pizza';
import { kioskUnitPrice } from './kioskTheme';
import { KioskMenuScreen, NO_FILTERS, type KioskFilters } from './KioskMenuScreen';
import { KioskCustomizeScreen } from './KioskCustomizeScreen';
import { KioskCartScreen } from './KioskCartScreen';
import { KioskCheckoutScreen, KioskConfirmationScreen } from './KioskCheckoutScreen';

export interface CartLine {
  /** Unique key per line so the same item can appear multiple times. */
  lineId: string;
  item: Item;
  qty: number;
  /** modifierId -> selected optionIds (duplicates encode multi-quantity). */
  selectedOptions: Record<number, number[]>;
  /** Pizza groups only: modifierId -> optionId -> side the topping is on. */
  pizzaSides?: PizzaSelections;
  specialRequest?: string;
}

/**
 * The kiosk's flow (android-kiosk `ui/main/`): MenuItemsActivity → ModifierViewActivity (item,
 * with ItemCustomizeActivity behind "Customize item") → ViewCartActivity ("Your cart") →
 * CheckoutActivity ("Review your order") → PayByCardActivity (totals, "Proceed to payment") →
 * payment done.
 */
type Screen = 'menu' | 'item' | 'cart' | 'review' | 'checkout' | 'confirmation';

/** Kiosk viewport in dp (portrait 1080×1920 px at 1.5 density). */
const DEVICE_W = 720;
const DEVICE_H = 1280;
/** The frame may show as little as 80% of the device's height so text stays readable. */
const MIN_VISIBLE_H = 1024;

/**
 * Kiosk preview: the menu as the Android kiosk shows it, so menu engineers and customers can
 * check items, categories, modifiers and prices. Local cart state, like POSPreview.
 */
export function KioskPreview({ initialShowOptional = false }: { initialShowOptional?: boolean }) {
  const { menus, selectedMenuId, setSelectedMenu, isDataLoaded, modifierModifierOptions } = useMenuStore();

  const [cartLines, setCartLines] = useState<CartLine[]>([]);
  const [screen, setScreen] = useState<Screen>('menu');
  const [customizeItem, setCustomizeItem] = useState<Item | null>(null);
  const [editingLineId, setEditingLineId] = useState<string | null>(null);
  /** Where "Go back" / "Update cart" return to from the item screen and the review screen. */
  const [itemReturn, setItemReturn] = useState<Screen>('menu');
  const [reviewReturn, setReviewReturn] = useState<Screen>('menu');
  /** Bumps so a fresh item screen remounts with default selections. */
  const [newInstance, setNewInstance] = useState(0);
  const [showOptional, setShowOptional] = useState(initialShowOptional);
  const [filters, setFilters] = useState<KioskFilters>(NO_FILTERS);
  /** Bumps on "Start new order" so the menu goes back to the top. */
  const [orderKey, setOrderKey] = useState(0);

  // Size the device: one dp = min(width / 720, height / 1024) px; the frame is 720 dp wide and
  // up to 1280 dp tall.
  const areaRef = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setArea({ w: width, h: height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [isDataLoaded, selectedMenuId]);
  const dpPx = area.w > 0 && area.h > 0 ? Math.min(area.w / DEVICE_W, area.h / MIN_VISIBLE_H) : 0;
  const frameStyle = {
    width: DEVICE_W * dpPx,
    height: Math.min(area.h, DEVICE_H * dpPx),
    '--kdp': `${dpPx}px`,
    // TextStyle: 16sp Poppins regular, black.
    fontSize: `${16 * dpPx}px`,
    lineHeight: 1.35,
  } as CSSProperties;

  const addToCart = (item: Item, selectedOptions: Record<number, number[]>, qty: number, pizzaSides?: PizzaSelections, specialRequest?: string) => {
    setCartLines((prev) => [
      ...prev,
      { lineId: `${item.id}-${Date.now()}-${Math.random()}`, item, qty, selectedOptions, pizzaSides, specialRequest },
    ]);
  };
  const removeFromCart = (lineId: string) => setCartLines((prev) => prev.filter((l) => l.lineId !== lineId));
  const changeQty = (lineId: string, qty: number) =>
    setCartLines((prev) => prev.map((l) => (l.lineId === lineId ? { ...l, qty } : l)));
  const clearCart = () => setCartLines([]);
  const startNewOrder = () => {
    clearCart();
    setFilters(NO_FILTERS);
    setOrderKey((n) => n + 1);
    setScreen('menu');
  };

  const subtotal = useMemo(
    () =>
      cartLines.reduce((s, l) => s + kioskUnitPrice(l.item.itemPrice, l.selectedOptions, modifierModifierOptions) * l.qty, 0),
    [cartLines, modifierModifierOptions],
  );

  const openItem = (item: Item) => {
    setEditingLineId(null);
    setNewInstance((n) => n + 1);
    setCustomizeItem(item);
    setItemReturn('menu');
    setScreen('item');
  };

  const editLine = (lineId: string, from: Screen) => {
    const line = cartLines.find((l) => l.lineId === lineId);
    if (!line) return;
    setEditingLineId(lineId);
    setCustomizeItem(line.item);
    setItemReturn(from);
    setScreen('item');
  };

  const openReview = (from: Screen) => {
    setReviewReturn(from);
    setScreen('review');
  };

  const editingLine = editingLineId ? cartLines.find((l) => l.lineId === editingLineId) : undefined;

  // ── Guard states ──
  if (!isDataLoaded) {
    return (
      <div className="flex h-full items-center justify-center rounded-lg border border-black/5 bg-[#FAFAFA]">
        <div className="text-center text-[#9A9A9A]">
          <Upload className="mx-auto mb-4 h-12 w-12 opacity-60" />
          <h3 className="mb-2 text-lg font-medium text-[#6B6B6B]">No Data Loaded</h3>
          <p className="text-sm">Import an Excel file or use the DoorDash extension to preview</p>
        </div>
      </div>
    );
  }
  if (!selectedMenuId) {
    return (
      <div className="flex h-full items-center justify-center rounded-lg border border-black/5 bg-[#FAFAFA] text-[#9A9A9A]">
        <p>Select a menu to preview</p>
      </div>
    );
  }

  let content: JSX.Element;
  if (screen === 'item' && customizeItem) {
    content = (
      <KioskCustomizeScreen
        key={editingLineId ?? `new-${newInstance}`}
        item={customizeItem}
        initialSelectedOptions={editingLine?.selectedOptions}
        initialQty={editingLine?.qty}
        initialPizzaSides={editingLine?.pizzaSides}
        initialSpecialRequest={editingLine?.specialRequest}
        showOptional={showOptional}
        cartLineCount={cartLines.length}
        onAddToCart={(item, opts, qty, pizzaSides, specialRequest) => {
          if (editingLineId) {
            setCartLines((prev) =>
              prev.map((l) =>
                l.lineId === editingLineId ? { ...l, selectedOptions: opts, qty, pizzaSides, specialRequest } : l,
              ),
            );
          } else {
            addToCart(item, opts, qty, pizzaSides, specialRequest);
          }
          setScreen(itemReturn);
          setEditingLineId(null);
          setCustomizeItem(null);
        }}
        onViewCart={() => cartLines.length > 0 && setScreen('cart')}
        onBack={() => {
          setScreen(itemReturn);
          setEditingLineId(null);
          setCustomizeItem(null);
        }}
      />
    );
  } else if (screen === 'cart' || screen === 'review') {
    const isReview = screen === 'review';
    content = (
      <KioskCartScreen
        variant={isReview ? 'review' : 'cart'}
        lines={cartLines}
        subtotal={subtotal}
        onBack={() => setScreen(isReview ? reviewReturn : 'menu')}
        onAddMore={() => setScreen('menu')}
        onRemove={removeFromCart}
        onChangeQty={changeQty}
        onEditLine={(lineId) => editLine(lineId, screen)}
        onSecondary={() => {
          clearCart();
          if (isReview) setScreen('menu');
        }}
        onCheckout={() => (isReview ? setScreen('checkout') : openReview('cart'))}
      />
    );
  } else if (screen === 'checkout') {
    content = (
      <KioskCheckoutScreen
        lines={cartLines}
        subtotal={subtotal}
        onBack={() => setScreen('review')}
        onProceed={() => setScreen('confirmation')}
      />
    );
  } else if (screen === 'confirmation') {
    content = (
      <KioskConfirmationScreen
        onNewOrder={startNewOrder}
      />
    );
  } else {
    content = (
      <KioskMenuScreen
        key={orderKey}
        onSelectItem={openItem}
        cartLineCount={cartLines.length}
        subtotal={subtotal}
        onViewCart={() => setScreen('cart')}
        onCheckout={() => openReview('menu')}
        filters={filters}
        onFiltersChange={setFilters}
        onStartNewOrder={startNewOrder}
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950">
      {/* Preview chrome: menu selector (not part of the kiosk screen) */}
      <div className="flex shrink-0 items-center gap-2 border-b border-zinc-800 bg-zinc-950 px-4 py-2">
        <Select
          value={selectedMenuId?.toString() ?? ''}
          onValueChange={(v) => {
            setSelectedMenu(v ? parseInt(v, 10) : null);
            setFilters(NO_FILTERS);
          }}
        >
          <SelectTrigger className="h-9 w-[min(220px,50vw)] border-zinc-700 bg-zinc-900 text-sm text-zinc-100">
            <SelectValue placeholder="Menu" />
          </SelectTrigger>
          <SelectContent className="border-zinc-700 bg-zinc-900 text-zinc-100">
            {menus.map((m) => (
              <SelectItem key={m.id} value={m.id.toString()} className="text-zinc-100">
                {m.menuName}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <label className="ml-auto flex cursor-pointer items-center gap-2 text-sm text-zinc-100">
          Show optional modifiers on item page
          <Switch checked={showOptional} onCheckedChange={setShowOptional} className="data-[state=unchecked]:bg-zinc-600" />
        </label>
      </div>

      {/* Portrait kiosk screen, sized in the device's dp */}
      <div className="min-h-0 flex-1 overflow-hidden p-4">
        <div ref={areaRef} className="flex h-full w-full items-center justify-center">
          {dpPx > 0 && (
            <div
              className="flex flex-col overflow-hidden rounded-xl bg-[#FAFAFA] font-sans text-black shadow-xl"
              style={frameStyle}
            >
              {content}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
