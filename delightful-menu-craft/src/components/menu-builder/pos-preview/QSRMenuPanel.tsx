import { useMemo } from 'react';
import { CircleSlash } from 'lucide-react';
import { useMenuStore } from '@/store/menuStore';
import { cn } from '@/lib/utils';
import type { Item } from '@/types/menu';
import { CategoryNoteBadge, ItemNoteBadge, useShareFeedback } from '@/contexts/ShareFeedbackContext';
import { POS_OUT_OF_STOCK, QSR_ITEM_TILE, posColor, posTint } from './posTileStyles';
import { isAvailableOnChannelAt } from '@/lib/visibility';
import { collectCategorySubtreeIds } from '@/lib/categoryTree';

interface QSRMenuPanelProps {
  onAddToTicket: (item: Item) => void;
  searchQuery?: string;
}

/** The POS fills each category column with up to 10 items before starting the next (`QsrHandlerImpl.kt:30`). */
const ITEMS_PER_COLUMN = 10;

/**
 * QSR "one-view" menu: one horizontally scrolling strip. Each category is a coloured header
 * bar over its items, which run down in columns of up to 10 (android-pos `fragment_qsr_menu.xml`,
 * `QsrMenuRepoImpl.kt:737-757`).
 */
export function QSRMenuPanel({ onAddToTicket, searchQuery = '' }: QSRMenuPanelProps) {
  const { categories, items, categoryItems, selectedMenuId } = useMenuStore();
  const sharing = useShareFeedback() !== null;

  const rootCategories = useMemo(() => {
    if (!selectedMenuId) return [];
    return categories
      .filter((c) => {
        const menuIdList =
          c.menuIds
            ?.split(',')
            .map((id) => parseInt(id.trim()))
            .filter((id) => !isNaN(id)) ?? [];
        return menuIdList.includes(selectedMenuId) && !c.parentCategoryId;
      })
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }, [categories, selectedMenuId]);

  const menuColumns = useMemo(() => {
    return rootCategories.map((cat) => {
      // Roll up items from the whole subcategory subtree (any depth), deduped.
      const subtreeIds = collectCategorySubtreeIds(cat.id, categories);
      const seen = new Set<number>();
      const flatItems: Item[] = [];
      for (const catId of subtreeIds) {
        const rows = categoryItems
          .filter((ci) => ci.categoryId === catId)
          .sort((a, b) => a.sortOrder - b.sortOrder);
        for (const ci of rows) {
          if (seen.has(ci.itemId)) continue;
          const item = items.find((i) => i.id === ci.itemId);
          if (item && isAvailableOnChannelAt(item, 'visibilityPos')) {
            seen.add(ci.itemId);
            flatItems.push(item);
          }
        }
      }

      return { category: cat, flatItems };
    });
  }, [rootCategories, categories, categoryItems, items]);

  const q = searchQuery.trim().toLowerCase();

  return (
    <div className="flex h-full min-h-0 items-start gap-[6px]">
      {menuColumns.map(({ category, flatItems }) => {
        const color = posColor(category.color);
        const visibleItems = q
          ? flatItems.filter(
              (item) =>
                item.itemName.toLowerCase().includes(q) ||
                (item.posDisplayName || '').toLowerCase().includes(q),
            )
          : flatItems;
        const columns: Item[][] = [];
        for (let i = 0; i < visibleItems.length; i += ITEMS_PER_COLUMN) {
          columns.push(visibleItems.slice(i, i + ITEMS_PER_COLUMN));
        }
        if (columns.length === 0) columns.push([]);
        return (
          <div key={category.id} className="flex w-max shrink-0 flex-col">
            {/* Category header: solid category colour, black Poppins Medium 11sp, left-aligned (`item_category_qsr.xml`) */}
            <div
              className={cn(
                'relative w-full min-w-[101px] truncate rounded-[5px] px-[6px] py-[6px] text-left text-[11px] font-medium leading-tight text-black',
                sharing && 'pr-[28px]',
              )}
              style={{ backgroundColor: color }}
            >
              {category.posDisplayName || category.categoryName}
              <CategoryNoteBadge category={category} className="absolute right-1 top-1" />
            </div>

            <div className="flex">
              {columns.map((col, idx) => (
                <div key={idx} className="flex flex-col">
                  {col.map((item) => (
                    <ItemTile key={item.id} item={item} color={color} onClick={() => onAddToTicket(item)} />
                  ))}
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ItemTile({ item, color, onClick }: { item: Item; color: string; onClick: () => void }) {
  const isUnavailable = item.stockStatus !== 'inStock';
  const sharing = useShareFeedback() !== null;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={isUnavailable}
      className={cn(
        // 101×49dp, margins end 9 / top 3 / bottom 4, Poppins Regular 11sp up to 3 lines, top-left.
        `relative ${QSR_ITEM_TILE} mb-[4px] mr-[9px] mt-[3px] box-border flex shrink-0 items-start overflow-hidden rounded-[5px] px-[5px] pb-[3px] pt-[3px] text-left transition-transform active:scale-[0.96]`,
        isUnavailable ? POS_OUT_OF_STOCK : 'text-white',
        // Client share page: a taller tile with a clear top strip for the checkbox and badge.
        sharing && 'h-[70px] pt-[25px]',
      )}
      style={isUnavailable ? undefined : { backgroundColor: posTint(color, 30) }}
    >
      <span className="line-clamp-3 text-[11px] font-normal leading-[1.2]">
        {item.posDisplayName || item.itemName}
      </span>
      {isUnavailable && (
        <CircleSlash className="absolute bottom-[3px] right-[3px] h-[14px] w-[14px]" aria-label="Out of stock" />
      )}
      <ItemNoteBadge item={item} />
    </button>
  );
}
