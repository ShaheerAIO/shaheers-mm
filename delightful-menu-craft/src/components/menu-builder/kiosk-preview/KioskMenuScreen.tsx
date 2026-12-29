import { useMemo, useRef, useState, useEffect, useCallback } from 'react';
import { useMenuStore } from '@/store/menuStore';
import type { Category, Item } from '@/types/menu';
import { isVisibleOnChannel, isAvailableOnChannelAt } from '@/lib/visibility';
import { collectCategorySubtreeIds } from '@/lib/categoryTree';
import { csvIds } from '@/lib/feedbackTargets';
import { CategoryNoteBadge } from '@/contexts/ShareFeedbackContext';
import { K, dp, footerButton, kioskMoney } from './kioskTheme';
import { KButton, KFooter, KImage, KPopup } from './kioskUi';
import { KioskItemCard } from './KioskItemCard';

interface KioskMenuScreenProps {
  onSelectItem: (item: Item) => void;
  cartLineCount: number;
  subtotal: number;
  onViewCart: () => void;
  onCheckout: () => void;
  onStartNewOrder: () => void;
  filters: KioskFilters;
  onFiltersChange: (filters: KioskFilters) => void;
}

/** Selected ids in the Allergens/tags popup. */
export interface KioskFilters {
  allergens: number[];
  tags: number[];
}
export const NO_FILTERS: KioskFilters = { allergens: [], tags: [] };

/** Items containing a selected allergen are hidden; with tags selected, an item needs one of them. */
function matchesFilters(item: Item, { allergens, tags }: KioskFilters): boolean {
  const itemTags = csvIds(item.tagIds);
  const itemAllergens = csvIds(item.allergenIds);
  return (tags.length === 0 || tags.some((t) => itemTags.includes(t))) && !allergens.some((a) => itemAllergens.includes(a));
}

interface Section {
  categoryId: number;
  category: Category;
  name: string;
  image: string;
  items: Item[];
}

/**
 * Kiosk menu (android-kiosk `res/layout/activity_menu_items.xml`): marketing banner (11% of the
 * screen), grey header bar (7%) with Allergens/tags, Start new order and search, a horizontal
 * category bar (12%) of image cards, then one scrolling 4-column grid with a header per category
 * (`MenuItemsActivity.kt:1142`). Tapping a category scrolls the grid; scrolling moves the
 * selected category. The footer (View cart / Checkout) shows only once the cart has a line
 * (`MenuItemsActivity.kt:1351`).
 */
export function KioskMenuScreen({
  onSelectItem,
  cartLineCount,
  subtotal,
  onViewCart,
  onCheckout,
  onStartNewOrder,
  filters,
  onFiltersChange,
}: KioskMenuScreenProps) {
  const { categories, items, categoryItems, selectedMenuId, itemModifiers, modifiers, allergens, tags } = useMenuStore();
  const [popup, setPopup] = useState<'filter' | 'search' | 'newOrder' | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const sectionRefs = useRef<Record<number, HTMLElement | null>>({});
  const tabRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const [activeCategoryId, setActiveCategoryId] = useState<number | null>(null);

  // Root categories of the active menu, kiosk-visible, in sort order.
  const rootCategories = useMemo(() => {
    if (!selectedMenuId) return [];
    return categories
      .filter((c) => {
        const menuIdList =
          c.menuIds
            ?.split(',')
            .map((id) => parseInt(id.trim()))
            .filter((id) => !isNaN(id)) ?? [];
        return (
          menuIdList.includes(selectedMenuId) &&
          !c.parentCategoryId &&
          isVisibleOnChannel(c, 'visibilityKiosk')
        );
      })
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }, [categories, selectedMenuId]);

  // One section per root category (its own items + all nested subcategory items
  // at any depth, deduped, gated by kiosk visibility + schedule). Empty sections
  // are dropped.
  const allSections = useMemo<Section[]>(() => {
    return rootCategories
      .map((cat) => {
        const subtreeIds = collectCategorySubtreeIds(cat.id, categories);
        const seen = new Set<number>();
        const list: Item[] = [];
        for (const catId of subtreeIds) {
          const rows = categoryItems
            .filter((ci) => ci.categoryId === catId)
            .sort((a, b) => a.sortOrder - b.sortOrder);
          for (const ci of rows) {
            if (seen.has(ci.itemId)) continue;
            const item = items.find((i) => i.id === ci.itemId);
            if (item && isAvailableOnChannelAt(item, 'visibilityKiosk')) {
              seen.add(ci.itemId);
              list.push(item);
            }
          }
        }
        return {
          categoryId: cat.id,
          category: cat,
          // The kiosk shows categoryName / itemName, not the POS display names.
          name: cat.categoryName,
          image: cat.kioskImage || cat.image,
          items: list,
        };
      })
      .filter((s) => s.items.length > 0);
  }, [rootCategories, categories, categoryItems, items]);
  const sections = useMemo(
    () =>
      allSections
        .map((s) => ({ ...s, items: s.items.filter((i) => matchesFilters(i, filters)) }))
        .filter((s) => s.items.length > 0),
    [allSections, filters],
  );

  // Items whose price the kiosk hides: a size modifier and a $0 item price (MenuItemAdapter.kt:85).
  const sizedItemIds = useMemo(() => {
    const sizeModIds = new Set(modifiers.filter((m) => m.isSizeModifier).map((m) => m.id));
    return new Set(itemModifiers.filter((im) => sizeModIds.has(im.modifierId)).map((im) => im.itemId));
  }, [modifiers, itemModifiers]);

  // "Allergens/tags" shows only when the menu's items carry any (MenuItemsActivity.kt:1069).
  const filterChoices = useMemo(() => {
    const menuItems = allSections.flatMap((s) => s.items);
    const allergenIds = new Set(menuItems.flatMap((i) => csvIds(i.allergenIds)));
    const tagIds = new Set(menuItems.flatMap((i) => csvIds(i.tagIds)));
    return {
      allergens: allergens.filter((a) => allergenIds.has(a.id)),
      tags: tags.filter((t) => tagIds.has(t.id)),
    };
  }, [allSections, allergens, tags]);
  const hasTagsOrAllergens = filterChoices.allergens.length > 0 || filterChoices.tags.length > 0;
  const activeFilterCount = filters.allergens.length + filters.tags.length;

  // Scrollspy: the selected category is the last section whose top has passed the grid's top.
  const syncActive = useCallback(() => {
    const c = scrollRef.current;
    if (!c || sections.length === 0) return;
    const threshold = c.scrollTop + 12;
    let current = sections[0].categoryId;
    for (const s of sections) {
      const el = sectionRefs.current[s.categoryId];
      if (el && el.offsetTop <= threshold) current = s.categoryId;
    }
    setActiveCategoryId(current);
  }, [sections]);

  useEffect(() => {
    setActiveCategoryId(sections[0]?.categoryId ?? null);
    scrollRef.current?.scrollTo({ top: 0 });
  }, [sections]);

  // Keep the selected category in view within the bar.
  useEffect(() => {
    if (activeCategoryId != null) {
      tabRefs.current[activeCategoryId]?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
    }
  }, [activeCategoryId]);

  const scrollToSection = (categoryId: number) => {
    setActiveCategoryId(categoryId);
    const c = scrollRef.current;
    const el = sectionRefs.current[categoryId];
    if (c && el) c.scrollTo({ top: el.offsetTop, behavior: 'smooth' });
  };

  const headerButton = {
    fontSize: dp(16),
    padding: `${dp(10)} ${dp(16)}`,
  };

  return (
    <div className="relative flex h-full min-h-0 flex-col" style={{ background: K.screen }}>
      {/* Marketing banner — restaurant images, which the menu file doesn't carry */}
      <div
        className="flex shrink-0 items-center justify-center"
        style={{ height: dp(141), background: '#EDEDED', color: '#A9A9A9', fontSize: dp(14) }}
      >
        Marketing banner
      </div>

      {/* Header bar */}
      <div
        className="flex shrink-0 items-center justify-end"
        style={{ height: dp(90), background: K.bar, padding: `0 ${dp(10)}`, gap: dp(10) }}
      >
        {hasTagsOrAllergens && (
          <KButton variant="outline" onClick={() => setPopup('filter')} style={headerButton}>
            <span className="flex items-center" style={{ gap: dp(10) }}>
              <FilterGlyph />
              Allergens/tags{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
            </span>
          </KButton>
        )}
        <KButton variant="outline" onClick={() => setPopup('newOrder')} style={{ ...headerButton, marginRight: dp(8) }}>
          <span className="flex items-center" style={{ gap: dp(10) }}>
            <StartNewGlyph />
            Start new order
          </span>
        </KButton>
        <button
          type="button"
          aria-label="Search"
          onClick={() => setPopup('search')}
          className="flex items-center justify-center"
          style={{ width: dp(60), height: dp(60), color: K.dullBlack }}
        >
          <svg viewBox="0 0 24 24" style={{ width: dp(34), height: dp(34) }} fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" strokeLinecap="round" />
          </svg>
        </button>
      </div>

      {/* Category bar */}
      {sections.length > 0 && (
        <div
          className="kiosk-scroll-x flex shrink-0 items-start overflow-x-auto"
          style={{ background: K.bar, paddingLeft: dp(5) }}
        >
          {sections.map((s) => {
            const isActive = s.categoryId === activeCategoryId;
            return (
              <button
                key={s.categoryId}
                ref={(el) => (tabRefs.current[s.categoryId] = el)}
                type="button"
                onClick={() => scrollToSection(s.categoryId)}
                className="flex shrink-0 flex-col items-stretch"
                style={{
                  width: dp(130),
                  height: dp(140),
                  margin: `${dp(4)} ${dp(8)} ${dp(10)}`,
                  borderRadius: dp(10),
                  background: isActive ? K.white : 'transparent',
                  boxShadow: isActive ? `0 ${dp(1)} ${dp(4)} rgba(0,0,0,0.12)` : 'none',
                }}
              >
                <KImage
                  src={s.image}
                  alt={s.name}
                  fit="contain"
                  style={{ marginTop: dp(5), minHeight: 0, flex: 1, width: '100%' }}
                />
                <span
                  className="line-clamp-2 text-center"
                  style={{
                    margin: `${dp(4)} 0`,
                    padding: `0 ${dp(3)}`,
                    fontSize: dp(14),
                    fontWeight: 500,
                    lineHeight: 1.2,
                    minHeight: '2.4em',
                    color: K.black,
                  }}
                >
                  {s.name}
                </span>
              </button>
            );
          })}
        </div>
      )}
      {/* item_shadow_header */}
      <div className="shrink-0" style={{ height: dp(5), background: 'linear-gradient(rgba(0,0,0,0.08), transparent)' }} />

      {/* One scrolling 4-column grid, a header per category */}
      <div
        ref={scrollRef}
        onScroll={syncActive}
        className="relative min-h-0 flex-1 overflow-y-auto"
        style={{ margin: `0 ${dp(5)}` }}
      >
        {sections.length === 0 ? (
          <div className="flex h-full items-center justify-center text-center" style={{ fontSize: dp(24), padding: dp(40) }}>
            {activeFilterCount > 0
              ? 'Sorry, no results found. Try selecting other filter options'
              : 'No kiosk-visible items in this menu'}
          </div>
        ) : (
          sections.map((s) => (
            <section key={s.categoryId} ref={(el) => (sectionRefs.current[s.categoryId] = el)}>
              <h2
                className="flex items-center"
                style={{ paddingLeft: dp(10), paddingTop: dp(15), fontSize: dp(18), fontWeight: 500, gap: dp(8) }}
              >
                <span className="truncate">{s.name}</span>
                <CategoryNoteBadge category={s.category} tone="light" />
              </h2>
              <div className="grid grid-cols-4">
                {s.items.map((item) => (
                  <KioskItemCard
                    key={item.id}
                    item={item}
                    hidePrice={sizedItemIds.has(item.id) && item.itemPrice === 0}
                    onClick={() => onSelectItem(item)}
                  />
                ))}
              </div>
            </section>
          ))
        )}
      </div>

      {cartLineCount > 0 && (
        <KFooter
          left={
            <KButton variant="outline" onClick={onViewCart} style={footerButton}>
              View cart ({cartLineCount})
            </KButton>
          }
          right={
            <KButton variant="primary" onClick={onCheckout} style={footerButton}>
              Checkout (${kioskMoney(subtotal)})
            </KButton>
          }
        />
      )}

      {popup === 'filter' && (
        <FilterPopup
          choices={filterChoices}
          initial={filters}
          onApply={(next) => {
            onFiltersChange(next);
            setPopup(null);
          }}
          onClose={() => setPopup(null)}
        />
      )}
      {popup === 'search' && (
        <SearchPopup
          items={allSections.flatMap((s) => s.items)}
          hidesPrice={(item) => sizedItemIds.has(item.id) && item.itemPrice === 0}
          onSelectItem={onSelectItem}
          onClose={() => setPopup(null)}
        />
      )}
      {popup === 'newOrder' && (
        <KPopup label="Start new order" onClose={() => setPopup(null)} style={{ maxWidth: dp(520), textAlign: 'center' }}>
          <div style={{ fontSize: dp(22), fontWeight: 500 }}>Are you sure you want to cancel your order?</div>
          <div style={{ marginTop: dp(10), color: K.snack }}>This will clear your current selections and start a new order</div>
          <div className="flex justify-center" style={{ marginTop: dp(30), gap: dp(20) }}>
            <KButton variant="outline" onClick={() => setPopup(null)} style={footerButton}>
              No
            </KButton>
            <KButton variant="primary" onClick={onStartNewOrder} style={footerButton}>
              Yes
            </KButton>
          </div>
        </KPopup>
      )}
    </div>
  );
}

/** Allergens/tags popup (`filter_popup_layout.xml`); choices take effect on Apply. */
function FilterPopup({
  choices,
  initial,
  onApply,
  onClose,
}: {
  choices: { allergens: { id: number; name: string }[]; tags: { id: number; name: string }[] };
  initial: KioskFilters;
  onApply: (filters: KioskFilters) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const group = (key: keyof KioskFilters, title: string, hint: string) =>
    choices[key].length > 0 && (
      <div style={{ marginTop: dp(20) }}>
        <div style={{ fontWeight: 500 }}>{title}</div>
        <div style={{ fontSize: dp(13), color: K.snack }}>{hint}</div>
        <div className="flex flex-wrap" style={{ gap: dp(10), marginTop: dp(10) }}>
          {choices[key].map(({ id, name }) => {
            const on = draft[key].includes(id);
            return (
              <button
                key={id}
                type="button"
                aria-pressed={on}
                onClick={() =>
                  setDraft((d) => ({ ...d, [key]: on ? d[key].filter((x) => x !== id) : [...d[key], id] }))
                }
                style={{
                  borderRadius: dp(50),
                  padding: `${dp(8)} ${dp(18)}`,
                  background: on ? K.primary : K.white,
                  color: on ? K.white : K.black,
                  boxShadow: `inset 0 0 0 ${dp(1)} ${on ? K.primary : K.disabledEdge}`,
                }}
              >
                {name}
              </button>
            );
          })}
        </div>
      </div>
    );
  return (
    <KPopup label="Filter" onClose={onClose}>
      <div style={{ fontSize: dp(22), fontWeight: 500 }}>Filter</div>
      <div className="min-h-0 overflow-y-auto">
        {group('allergens', 'Allergens', 'Hide items that contain')}
        {group('tags', 'Tags', 'Show items tagged')}
      </div>
      <div className="flex justify-between" style={{ marginTop: dp(30) }}>
        <KButton variant="outline" onClick={() => setDraft(NO_FILTERS)}>
          Clear all selections
        </KButton>
        <KButton variant="primary" onClick={() => onApply(draft)}>
          Apply
        </KButton>
      </div>
    </KPopup>
  );
}

/** Search popup (`search_popup_layout.xml`): matches item names, 3 across. */
function SearchPopup({
  items,
  hidesPrice,
  onSelectItem,
  onClose,
}: {
  items: Item[];
  hidesPrice: (item: Item) => boolean;
  onSelectItem: (item: Item) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  // An item in two categories is listed once.
  const results = q
    ? [...new Map(items.filter((i) => i.itemName.toLowerCase().includes(q)).map((i) => [i.id, i])).values()]
    : [];
  return (
    <KPopup label="Search" onClose={onClose}>
      <div className="flex items-center justify-between">
        <span style={{ fontSize: dp(22), fontWeight: 500 }}>Search for menu item</span>
        <button type="button" onClick={onClose} style={{ color: K.primary, padding: dp(8) }}>
          Close
        </button>
      </div>
      <input
        autoFocus
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search for menu item"
        aria-label="Search for menu item"
        className="w-full focus:outline-none"
        style={{
          marginTop: dp(12),
          padding: `${dp(12)} ${dp(16)}`,
          background: K.white,
          borderRadius: dp(10),
          border: `${dp(1)} solid ${K.disabledEdge}`,
        }}
      />
      {q && (
        <div style={{ marginTop: dp(10), color: K.snack }}>
          {results.length} {results.length === 1 ? 'result' : 'results'} found
        </div>
      )}
      <div className="grid min-h-0 grid-cols-3 overflow-y-auto">
        {results.map((item) => (
          <KioskItemCard key={item.id} item={item} hidePrice={hidesPrice(item)} onClick={() => onSelectItem(item)} />
        ))}
      </div>
    </KPopup>
  );
}

/** `drawable/ic_filter` stand-in. */
function FilterGlyph() {
  return (
    <svg viewBox="0 0 24 24" style={{ width: dp(20), height: dp(20) }} fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
      <path d="M4 6h16M7 12h10M10 18h4" strokeLinecap="round" />
    </svg>
  );
}

/** `drawable/ic_start_new` stand-in. */
function StartNewGlyph() {
  return (
    <svg viewBox="0 0 24 24" style={{ width: dp(20), height: dp(20) }} fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3 3v5h5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
