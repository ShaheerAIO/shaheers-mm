import { useMemo, useRef, useState, useEffect, useCallback } from 'react';
import { useMenuStore } from '@/store/menuStore';
import type { Category, Item } from '@/types/menu';
import { isVisibleOnChannel, isAvailableOnChannelAt } from '@/lib/visibility';
import { collectCategorySubtreeIds } from '@/lib/categoryTree';
import { CategoryNoteBadge } from '@/contexts/ShareFeedbackContext';
import { K, dp, footerButton, kioskMoney } from './kioskTheme';
import { KButton, KFooter, KImage } from './kioskUi';
import { KioskItemCard } from './KioskItemCard';

interface KioskMenuScreenProps {
  onSelectItem: (item: Item) => void;
  cartLineCount: number;
  subtotal: number;
  onViewCart: () => void;
  onCheckout: () => void;
  onStartNewOrder: () => void;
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
}: KioskMenuScreenProps) {
  const { categories, items, categoryItems, selectedMenuId, itemModifiers, modifiers } = useMenuStore();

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
  const sections = useMemo<Section[]>(() => {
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

  // Items whose price the kiosk hides: a size modifier and a $0 item price (MenuItemAdapter.kt:85).
  const sizedItemIds = useMemo(() => {
    const sizeModIds = new Set(modifiers.filter((m) => m.isSizeModifier).map((m) => m.id));
    return new Set(itemModifiers.filter((im) => sizeModIds.has(im.modifierId)).map((im) => im.itemId));
  }, [modifiers, itemModifiers]);

  // "Allergens/tags" shows only when the menu's items carry any (MenuItemsActivity.kt:1069).
  const hasTagsOrAllergens = useMemo(
    () => sections.some((s) => s.items.some((i) => !!i.tagIds?.trim() || !!i.allergenIds?.trim())),
    [sections],
  );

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
    <div className="flex h-full min-h-0 flex-col" style={{ background: K.screen }}>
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
          <KButton variant="outline" style={headerButton}>
            <span className="flex items-center" style={{ gap: dp(10) }}>
              <FilterGlyph />
              Allergens/tags
            </span>
          </KButton>
        )}
        <KButton variant="outline" onClick={onStartNewOrder} style={{ ...headerButton, marginRight: dp(8) }}>
          <span className="flex items-center" style={{ gap: dp(10) }}>
            <StartNewGlyph />
            Start new order
          </span>
        </KButton>
        <span className="flex items-center justify-center" style={{ width: dp(60), height: dp(60), color: K.dullBlack }} aria-hidden>
          <svg viewBox="0 0 24 24" style={{ width: dp(34), height: dp(34) }} fill="none" stroke="currentColor" strokeWidth="1.8">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" strokeLinecap="round" />
          </svg>
        </span>
      </div>

      {/* Category bar */}
      {sections.length > 0 && (
        <div
          className="flex shrink-0 items-start overflow-x-auto"
          style={{ height: dp(154), background: K.bar, paddingLeft: dp(5), scrollbarWidth: 'none' }}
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
                  iconSize={28}
                  style={{ marginTop: dp(5), minHeight: 0, flex: 1, width: '100%', background: s.image ? 'transparent' : undefined }}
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
            No kiosk-visible items in this menu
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
    </div>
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
