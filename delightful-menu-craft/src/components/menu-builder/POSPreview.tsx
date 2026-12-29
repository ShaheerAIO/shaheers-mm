import { useMemo, useState, useEffect, useCallback } from 'react';
import { useMenuStore } from '@/store/menuStore';
import { cn } from '@/lib/utils';
import {
  Upload,
  Search,
  Filter,
  MoreVertical,
  Trash2,
  AlertCircle,
  Image as ImageIcon,
  List,
  ArrowLeft,
  Pencil,
} from 'lucide-react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import type { Item } from '@/types/menu';
import { QSRMenuPanel } from './pos-preview/QSRMenuPanel';
import { TSRMenuPanel } from './pos-preview/TSRMenuPanel';
import { ModifierPanel, itemHasPopupModifiers } from './pos-preview/ModifierPanel';
import { effectiveItemTaxRate } from '@/lib/tax';
import { effectiveUnitPrice } from '@/lib/posPricing';
import { posColor } from './pos-preview/posTileStyles';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface TicketLine {
  /** Unique key per line so the same item can appear multiple times */
  lineId: string;
  item: Item;
  qty: number;
  /** modifierId -> selected optionIds */
  selectedOptions: Record<number, number[]>;
  specialRequest?: string;
}

type PosMode = 'qsr' | 'tsr';

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function POSPreview() {
  const {
    menus,
    selectedMenuId,
    setSelectedMenu,
    isDataLoaded,
    itemModifiers,
    modifiers,
    modifierModifierOptions,
    taxRate,
    customTaxes,
    categories,
    categoryItems,
  } = useMenuStore();

  // POS mode toggle
  const [posMode, setPosMode] = useState<PosMode>('tsr');

  // TSR image / text view toggle
  const [tsrImageMode, setTsrImageMode] = useState(true);
  /** TSR "Main Menu" returns the hierarchy to its top level (remounts the panel). */
  const [tsrResetKey, setTsrResetKey] = useState(0);
  const [orderType, setOrderType] = useState<'Dine-in' | 'Takeout'>('Dine-in');

  // Search
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const handleSearchToggle = () => {
    if (searchOpen) {
      setSearchOpen(false);
      setSearchQuery('');
    } else {
      setSearchOpen(true);
    }
  };

  const handleSetPosMode = (mode: PosMode) => {
    setPosMode(mode);
    setSearchOpen(false);
    setSearchQuery('');
  };

  // Local ticket state
  const [ticketLines, setTicketLines] = useState<TicketLine[]>([]);

  // QSR modifier panel state
  const [qsrModifierItem, setQsrModifierItem] = useState<Item | null>(null);
  const [editingLineId, setEditingLineId] = useState<string | null>(null);
  /** Bumps when opening the modifier panel for a *new* line so React remounts with fresh state. */
  const [qsrModifierNewInstance, setQsrModifierNewInstance] = useState(0);

  /** Dims ticket when modifier panel is open and Done is not yet allowed (QSR + TSR). */
  const [ticketModifierBlocked, setTicketModifierBlocked] = useState(false);
  const handleModifierTicketBlock = useCallback((blocked: boolean) => {
    setTicketModifierBlocked(blocked);
  }, []);

  useEffect(() => {
    setTicketModifierBlocked(false);
  }, [posMode]);

  const addToTicket = (
    item: Item,
    selectedOptions: Record<number, number[]> = {},
    qty = 1,
    specialRequest = '',
  ) => {
    setTicketLines((prev) => [
      ...prev,
      {
        lineId: `${item.id}-${Date.now()}-${Math.random()}`,
        item,
        qty,
        selectedOptions,
        specialRequest,
      },
    ]);
  };

  const removeFromTicket = (lineId: string) => {
    setTicketLines((prev) => prev.filter((l) => l.lineId !== lineId));
  };

  const clearTicket = () => setTicketLines([]);

  // QSR item click handler - opens modifier panel when item has modifiers,
  // otherwise fast-adds to ticket. Reads fresh state from the store directly
  // to avoid any stale-closure issues with React's render snapshot.
  const handleQsrItemClick = (item: Item) => {
    const {
      itemModifiers: freshItemModifiers,
      modifiers: freshModifiers,
      modifierModifierOptions: freshModifierModifierOptions,
      modifierOptions: freshModifierOptions,
    } = useMenuStore.getState();
    if (
      !itemHasPopupModifiers(
        item.id,
        freshItemModifiers,
        freshModifiers,
        freshModifierModifierOptions,
        freshModifierOptions,
      )
    ) {
      addToTicket(item, {}, 1);
      return;
    }
    setEditingLineId(null);
    setQsrModifierNewInstance((n) => n + 1);
    setQsrModifierItem(item);
  };

  const qsrModifierInitialSelections = useMemo(() => {
    if (!editingLineId) return undefined;
    return ticketLines.find((l) => l.lineId === editingLineId)?.selectedOptions;
  }, [editingLineId, ticketLines]);

  const qsrModifierInitialQty = useMemo(() => {
    if (!editingLineId) return undefined;
    return ticketLines.find((l) => l.lineId === editingLineId)?.qty;
  }, [editingLineId, ticketLines]);

  /** Selections limited to size modifiers: a size option replaces the item price. */
  const sizeOnly = (selected: Record<number, number[]>) =>
    Object.fromEntries(
      Object.entries(selected).filter(([id]) => modifiers.find((m) => m.id === Number(id))?.isSizeModifier),
    );

  /** The colour of the item's top-level category in this menu — QSR tiles and modifiers inherit it. */
  const categoryColorOf = (item: Item): string => {
    for (const ci of categoryItems.filter((c) => c.itemId === item.id)) {
      let cat = categories.find((c) => c.id === ci.categoryId);
      while (cat?.parentCategoryId) {
        const parent = categories.find((c) => c.id === cat?.parentCategoryId);
        if (!parent) break;
        cat = parent;
      }
      const inMenu = cat?.menuIds?.split(',').map((id) => parseInt(id.trim(), 10)).includes(selectedMenuId ?? -1);
      if (cat && inMenu) return posColor(cat.color);
    }
    return posColor(undefined);
  };

  // Financials
  const subtotal = useMemo(
    () =>
      ticketLines.reduce((s, l) => {
        const unit = effectiveUnitPrice(l.item.itemPrice, l.selectedOptions, modifiers, modifierModifierOptions);
        return s + unit * l.qty;
      }, 0),
    [ticketLines, modifiers, modifierModifierOptions],
  );
  const tax = useMemo(() => {
    const raw = ticketLines.reduce((s, l) => {
      const unit = effectiveUnitPrice(l.item.itemPrice, l.selectedOptions, modifiers, modifierModifierOptions);
      const base = unit * l.qty;
      const rate = effectiveItemTaxRate(l.item, customTaxes, taxRate);
      return s + base * (rate / 100);
    }, 0);
    return Math.round(raw * 100) / 100;
  }, [ticketLines, modifiers, modifierModifierOptions, customTaxes, taxRate]);
  const total = Math.round((subtotal + tax) * 100) / 100;

  // ---------------------------------------------------------------------------
  // Guard states
  // ---------------------------------------------------------------------------

  if (!isDataLoaded) {
    return (
      <div className="pos-preview-dark flex h-full items-center justify-center rounded-lg bg-[hsl(var(--pos-shell))]">
        <div className="text-center text-[hsl(var(--pos-text-muted))]">
          <Upload className="mx-auto mb-4 h-12 w-12 opacity-60" />
          <h3 className="mb-2 text-lg font-medium text-[hsl(var(--pos-text))]">No data loaded</h3>
          <p className="text-sm">Import an Excel file or use the DoorDash extension to preview</p>
        </div>
      </div>
    );
  }

  if (!selectedMenuId) {
    return (
      <div className="pos-preview-dark flex h-full items-center justify-center rounded-lg bg-[hsl(var(--pos-shell))] text-[hsl(var(--pos-text-muted))]">
        <p>Select a menu to preview</p>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // Render — mirrors the Android POS register (android-pos `register_fragment.xml`,
  // `fragment_ticket.xml`, `fragment_qsr_menu.xml`, `fragment_menu_tsr.xml`).
  // ---------------------------------------------------------------------------

  const isTsr = posMode === 'tsr';
  const outlineBtn =
    'flex h-[41px] flex-1 items-center justify-center rounded-[5px] border border-[hsl(var(--pos-tertiary))] text-[12px] font-medium text-white';
  const greyBtn =
    'flex h-[41px] flex-1 items-center justify-center rounded-[5px] bg-[hsl(var(--pos-divider))] text-[12px] font-medium text-[hsl(var(--pos-panel))]';
  const primaryBtn =
    'flex h-[41px] flex-1 items-center justify-center rounded-[5px] bg-[hsl(var(--pos-primary))] text-[12px] font-medium text-white';

  return (
    <div className="pos-preview-dark flex h-full min-h-0 flex-col overflow-hidden rounded-lg bg-[hsl(var(--pos-ticket-bg))] text-[hsl(var(--pos-text))]">
      <div className="flex min-h-0 flex-1">
        {/* ── Left: ticket, 40.6% wide ── */}
        <aside className="relative flex w-[40.6%] min-w-[280px] flex-col bg-[hsl(var(--pos-ticket-bg))]">
          {/* Header: Ticket 1 · Table 1 | John Doe · Unpaid · edit · more */}
          <div className="flex h-[50px] shrink-0 items-center gap-2 px-[10px]">
            {isTsr && <ArrowLeft className="h-4 w-4 shrink-0 text-white" aria-hidden />}
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-semibold leading-tight text-white">Ticket 1</p>
              <p className="truncate text-[12px] leading-tight text-[hsl(var(--pos-text-muted))]">Table 1 | John Doe</p>
            </div>
            <span className="shrink-0 rounded-[4px] bg-[hsl(var(--pos-unpaid))] px-2 py-0.5 text-[11px] font-medium text-white">
              Unpaid
            </span>
            <Pencil className="h-4 w-4 shrink-0 text-white" aria-hidden />
            <MoreVertical className="h-4 w-4 shrink-0 text-white" aria-hidden />
          </div>

          {/* Name field + Dine-in / Takeout */}
          <div className="flex h-[35px] shrink-0 items-center gap-2 px-[10px]">
            <div className="flex h-[28px] min-w-0 flex-1 items-center rounded-[5px] border border-[hsl(var(--pos-divider))] px-2 text-[11px] text-[hsl(var(--pos-text-muted))]">
              Name
            </div>
            <div className="flex h-[28px] shrink-0 overflow-hidden rounded-[8px] border border-[hsl(var(--pos-divider))]">
              {(['Dine-in', 'Takeout'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setOrderType(t)}
                  className={cn(
                    'px-3 text-[11px] font-medium',
                    orderType === t ? 'rounded-[8px] bg-[hsl(var(--pos-primary))] text-white' : 'text-[hsl(var(--pos-text-muted))]',
                  )}
                >
                  {t}
                </button>
              ))}
            </div>
          </div>

          {isTsr && (
            <div className="mt-1 flex h-[43px] shrink-0 items-center gap-2 bg-[hsl(var(--pos-surface))] px-[10px]">
              <span className="rounded-full bg-[hsl(var(--pos-primary))] px-3 py-1 text-[11px] font-medium text-white">Guest 1</span>
            </div>
          )}

          {/* Column headers */}
          <div className="mt-1 grid shrink-0 grid-cols-[1fr_32px_58px_58px] gap-x-1 border-b border-[hsl(var(--pos-divider))] px-[10px] pb-1 text-[12px] text-[hsl(var(--pos-text-muted))]">
            <span>Item Name</span>
            <span className="text-center">Qty</span>
            <span className="text-right">Price</span>
            <span className="text-right">Total</span>
          </div>

          {/* Ticket rows */}
          <div className="min-h-0 flex-1 overflow-y-auto px-[6px] py-[4px]">
            {isTsr && ticketLines.length > 0 && (
              <div className="mb-1 flex h-[25px] items-center rounded-[3px] bg-[hsl(var(--pos-surface))] px-2 text-[11px] text-white">
                Guest 1
              </div>
            )}
            {ticketLines.length === 0 ? (
              <p className="py-10 text-center text-[11px] text-[hsl(var(--pos-text-muted))]">
                {isTsr ? 'Select an item from the menu to add it here' : 'Tap an item tile to add it'}
              </p>
            ) : (
              ticketLines.map((line) => {
                const canEdit = posMode === 'qsr' && itemModifiers.some((im) => im.itemId === line.item.id);
                const unitPrice = effectiveUnitPrice(line.item.itemPrice, line.selectedOptions, modifiers, modifierModifierOptions);
                const basePrice = effectiveUnitPrice(line.item.itemPrice, sizeOnly(line.selectedOptions), modifiers, modifierModifierOptions);
                return (
                  <div
                    key={line.lineId}
                    onClick={() => {
                      if (canEdit) {
                        setQsrModifierItem(line.item);
                        setEditingLineId(line.lineId);
                      }
                    }}
                    className={cn(
                      'group mb-[4px] rounded-[3px] border border-[hsl(var(--pos-panel))] bg-[hsl(var(--pos-ticket-bg))] px-[4px] py-[5px]',
                      canEdit && 'cursor-pointer',
                      editingLineId === line.lineId && 'shadow-[inset_0_0_0_2px_hsl(var(--pos-tertiary))]',
                    )}
                  >
                    <div className="grid grid-cols-[1fr_32px_58px_58px] gap-x-1 text-[12px] text-white">
                      <span className="flex min-w-0 items-center gap-1">
                        <span className="truncate">{line.item.posDisplayName || line.item.itemName}</span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            removeFromTicket(line.lineId);
                          }}
                          className="shrink-0 text-[hsl(var(--pos-text-muted))] opacity-0 transition-opacity group-hover:opacity-100"
                          aria-label="Remove"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </span>
                      <span className="text-center tabular-nums">{line.qty}</span>
                      <span className="text-right tabular-nums">${basePrice.toFixed(2)}</span>
                      <span className="text-right tabular-nums">${(unitPrice * line.qty).toFixed(2)}</span>
                    </div>
                    <TicketLineOptions line={line} />
                    {line.specialRequest && (
                      <p className="mt-[2px] break-words pl-3 text-[11px] italic text-[hsl(var(--pos-text-muted))]">
                        {line.specialRequest}
                      </p>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Totals block (#242528) + action buttons */}
          <div className="shrink-0 space-y-[8px] bg-[hsl(var(--pos-panel))] px-[10px] py-[8px]">
            <div className="grid grid-cols-2 gap-x-4 text-[11px]">
              <div className="space-y-[3px] text-[hsl(var(--pos-text-muted))]">
                <Row label="Loyalty points" value="0" />
                <Row label="Discount" value="$0.00" />
                <Row label="Tips" value="$0.00" />
                <Row label="Convenience Fee" value="$0.00" />
              </div>
              <div className="space-y-[3px] text-white">
                <Row label="Subtotal" value={`$${subtotal.toFixed(2)}`} />
                <Row label="Sales Tax" value={`$${tax.toFixed(2)}`} />
                <Row label="Balance Due" value={`$${total.toFixed(2)}`} />
                <div className="flex items-baseline justify-between">
                  <span>Total</span>
                  <span className="text-[14px] font-semibold tabular-nums">${total.toFixed(2)}</span>
                </div>
              </div>
            </div>

            {isTsr ? (
              <div className="space-y-[6px]">
                <div className="flex gap-[6px]">
                  <div className="flex flex-1 gap-[6px]">
                    <button type="button" className={outlineBtn}>Guests</button>
                    <button type="button" className={outlineBtn}>Split Ticket</button>
                  </div>
                  <div className="flex flex-1 gap-[6px]">
                    <button type="button" className={greyBtn}>Hold</button>
                    <button type="button" className={greyBtn}>Stay</button>
                    <button type="button" className={greyBtn}>Send</button>
                  </div>
                </div>
                <div className="flex gap-[6px]">
                  <div className="flex flex-1 gap-[6px]">
                    <button type="button" onClick={clearTicket} className={outlineBtn}>Cancel</button>
                    <button type="button" className={outlineBtn}>Print</button>
                  </div>
                  <button type="button" className={primaryBtn}>Pay</button>
                </div>
              </div>
            ) : (
              <div className="flex gap-[6px]">
                <div className="flex flex-1 flex-col gap-[6px]">
                  <button type="button" className={greyBtn}>Save &amp; send</button>
                  <div className="flex gap-[6px]">
                    <button type="button" onClick={clearTicket} className={outlineBtn}>Cancel</button>
                    <button type="button" className={outlineBtn}>Print</button>
                  </div>
                </div>
                <div className="flex flex-1 flex-col gap-[6px]">
                  <button
                    type="button"
                    className="flex h-[41px] items-center justify-center rounded-[5px] bg-[hsl(var(--pos-oos-bg))] text-[12px] font-medium text-white"
                  >
                    Card
                  </button>
                  <div className="flex gap-[6px]">
                    <button type="button" className={primaryBtn}>Cash</button>
                    <button type="button" className={outlineBtn}>$ Options</button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {ticketModifierBlocked && (
            <div
              className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-black/75 px-4 text-center"
              aria-live="polite"
              role="status"
            >
              <AlertCircle className="h-10 w-10 shrink-0 text-[hsl(var(--pos-tertiary))]" aria-hidden />
              <p className="max-w-[240px] text-sm font-semibold leading-snug text-white">Finish modifier selections</p>
              <p className="max-w-[220px] text-xs leading-relaxed text-[hsl(var(--pos-text-muted))]">
                Complete the choices on the menu panel (same rules as Done), or press Cancel to go back.
              </p>
            </div>
          )}
        </aside>

        {/* ── Right: menu pane ── */}
        <section className="flex min-w-0 flex-1 flex-col bg-[hsl(var(--pos-shell))]">
          {/* Top bar (#1C1C1E) */}
          <div
            className={cn(
              'flex shrink-0 items-center justify-between gap-2 bg-[hsl(var(--pos-topbar))] px-[8px]',
              isTsr ? 'h-[60px]' : 'h-[44px]',
            )}
          >
            <div className="flex min-w-0 flex-1 items-center gap-2">
              {isTsr ? (
                <button
                  type="button"
                  onClick={() => {
                    setTsrResetKey((k) => k + 1);
                    setTicketModifierBlocked(false);
                  }}
                  className="flex h-[36px] w-[18%] min-w-[84px] shrink-0 items-center justify-center rounded-[10px] bg-[hsl(var(--pos-primary))] text-[12px] font-medium text-white"
                >
                  Main Menu
                </button>
              ) : (
                <Select
                  value={selectedMenuId?.toString() ?? ''}
                  onValueChange={(v) => setSelectedMenu(v ? parseInt(v, 10) : null)}
                >
                  <SelectTrigger className="h-[32px] w-[24%] min-w-[120px] rounded-[6px] border-[1.5px] border-[hsl(var(--pos-divider))] bg-[hsl(var(--pos-panel))] text-[12px] text-[hsl(var(--pos-text))]">
                    <SelectValue placeholder="Menu" />
                  </SelectTrigger>
                  <SelectContent className="border-[hsl(var(--pos-divider))] bg-[#242528] text-[#FCFCFD]">
                    {menus.map((m) => (
                      <SelectItem key={m.id} value={m.id.toString()} className="text-[12px]">
                        {m.posDisplayName || m.menuName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}

              {/* Preview-only: switch between the QSR and TSR register */}
              <div className="flex shrink-0 overflow-hidden rounded-[5px] border border-[hsl(var(--pos-divider))]">
                {(['qsr', 'tsr'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => handleSetPosMode(mode)}
                    className={cn(
                      'px-3 py-1 text-[11px] font-medium uppercase',
                      posMode === mode ? 'bg-[hsl(var(--pos-primary))] text-white' : 'text-[hsl(var(--pos-text-muted))]',
                    )}
                  >
                    {mode}
                  </button>
                ))}
              </div>

              {isTsr && (
                <div className="flex shrink-0 overflow-hidden rounded-[5px] border border-[hsl(var(--pos-divider))]">
                  <button
                    type="button"
                    onClick={() => setTsrImageMode(true)}
                    className={cn('p-1.5', tsrImageMode ? 'bg-[hsl(var(--pos-primary))] text-white' : 'text-[hsl(var(--pos-text-muted))]')}
                    aria-label="Image view"
                    aria-pressed={tsrImageMode}
                  >
                    <ImageIcon className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setTsrImageMode(false)}
                    className={cn('p-1.5', !tsrImageMode ? 'bg-[hsl(var(--pos-primary))] text-white' : 'text-[hsl(var(--pos-text-muted))]')}
                    aria-label="List view"
                    aria-pressed={!tsrImageMode}
                  >
                    <List className="h-4 w-4" />
                  </button>
                </div>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {isTsr || searchOpen ? (
                <div className="flex h-[32px] w-[min(300px,30vw)] items-center gap-1.5 rounded-[5px] bg-[hsl(var(--pos-surface))] px-2">
                  <Search className="h-4 w-4 shrink-0 text-[hsl(var(--pos-text-muted))]" />
                  <input
                    autoFocus={!isTsr}
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => e.key === 'Escape' && (isTsr ? setSearchQuery('') : handleSearchToggle())}
                    placeholder="Search"
                    className="min-w-0 flex-1 bg-transparent text-[12px] text-white placeholder:text-[hsl(var(--pos-text-muted))] focus:outline-none"
                  />
                </div>
              ) : null}
              <button type="button" className="p-2 text-white" aria-label="Filter">
                <Filter className="h-4 w-4" />
              </button>
              {!isTsr && (
                <button type="button" onClick={handleSearchToggle} className="p-2 text-white" aria-label="Search">
                  <Search className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>

          {/* Menu content */}
          <div
            className={cn(
              'min-h-0 flex-1',
              posMode === 'qsr' && qsrModifierItem && 'flex flex-col overflow-hidden',
              posMode === 'qsr' && !qsrModifierItem && 'overflow-x-auto overflow-y-hidden p-[6px]',
            )}
          >
            {posMode === 'qsr' ? (
              qsrModifierItem ? (
                <ModifierPanel
                  key={editingLineId ?? `new-${qsrModifierNewInstance}`}
                  item={qsrModifierItem}
                  categoryColor={categoryColorOf(qsrModifierItem)}
                  isEditing={editingLineId !== null}
                  initialSelectedOptions={qsrModifierInitialSelections}
                  initialQty={qsrModifierInitialQty}
                  initialSpecialRequest={ticketLines.find((l) => l.lineId === editingLineId)?.specialRequest}
                  onTicketBlockChange={handleModifierTicketBlock}
                  onDone={(item, opts, qty, specialRequest) => {
                    if (editingLineId) {
                      setTicketLines((prev) =>
                        prev.map((line) =>
                          line.lineId === editingLineId ? { ...line, selectedOptions: opts, qty, specialRequest } : line,
                        ),
                      );
                      setEditingLineId(null);
                    } else {
                      addToTicket(item, opts, qty, specialRequest);
                    }
                    setQsrModifierItem(null);
                  }}
                  onCancel={() => {
                    if (editingLineId) {
                      // POS labels this "Remove" on a reopened line.
                      removeFromTicket(editingLineId);
                      setEditingLineId(null);
                    }
                    setQsrModifierItem(null);
                  }}
                />
              ) : (
                <QSRMenuPanel onAddToTicket={handleQsrItemClick} searchQuery={searchQuery} />
              )
            ) : (
              <TSRMenuPanel
                key={tsrResetKey}
                onAddToTicket={addToTicket}
                onTicketBlockChange={handleModifierTicketBlock}
                searchQuery={searchQuery}
                imageMode={tsrImageMode}
              />
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-2">
      <span className="truncate">{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sub-component: modifier lines under a ticket row — one per option, "2x Name"
// when repeated, price in its own column (android-pos `utils/Utils.kt:145+`).
// ---------------------------------------------------------------------------

function TicketLineOptions({ line }: { line: TicketLine }) {
  const { modifiers, modifierOptions, modifierModifierOptions } = useMenuStore();

  const rows: { key: string; label: string; price: number | null }[] = [];
  for (const [modifierIdStr, optionIds] of Object.entries(line.selectedOptions)) {
    const modifierId = parseInt(modifierIdStr, 10);
    const isSize = modifiers.find((m) => m.id === modifierId)?.isSizeModifier ?? false;
    const counts = new Map<number, number>();
    for (const id of optionIds) counts.set(id, (counts.get(id) ?? 0) + 1);
    for (const [optionId, count] of counts) {
      const option = modifierOptions.find((o) => o.id === optionId);
      if (!option) continue;
      const name = option.posDisplayName || option.optionName;
      const unit =
        modifierModifierOptions.find((m) => m.modifierId === modifierId && m.modifierOptionId === optionId)?.maxLimit ?? 0;
      rows.push({
        key: `${modifierId}-${optionId}`,
        label: count > 1 ? `${count}x ${name}` : name,
        // A size option sets the item price (shown on the item row), so it has no price of its own here.
        price: isSize || unit <= 0 ? null : unit * count,
      });
    }
  }

  if (rows.length === 0) return null;

  return (
    <div className="mt-[2px]">
      {rows.map((r) => (
        <div key={r.key} className="grid grid-cols-[1fr_32px_58px_58px] gap-x-1 text-[11px] text-[hsl(var(--pos-text-muted))]">
          <span className="truncate pl-3">{r.label}</span>
          <span />
          <span className="text-right tabular-nums">{r.price !== null ? `$${r.price.toFixed(2)}` : ''}</span>
          <span />
        </div>
      ))}
    </div>
  );
}
