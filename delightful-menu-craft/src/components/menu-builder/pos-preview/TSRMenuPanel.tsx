import { Fragment, useState, useMemo, useCallback } from 'react';
import { CircleSlash } from 'lucide-react';
import { useMenuStore } from '@/store/menuStore';
import { cn } from '@/lib/utils';
import type { Item } from '@/types/menu';
import { ModifierPanel, itemHasPopupModifiers } from './ModifierPanel';
import { POS_OUT_OF_STOCK, POS_SELECTED, TSR_GRID, TSR_SHARE_TILE, TSR_TILE, posColor } from './posTileStyles';
import { isAvailableOnChannelAt } from '@/lib/visibility';
import { CategoryNoteBadge, ItemNoteBadge, useShareFeedback } from '@/contexts/ShareFeedbackContext';

interface TSRMenuPanelProps {
  onAddToTicket: (item: Item, selectedOptions: Record<number, number[]>, qty: number, specialRequest?: string) => void;
  onTicketBlockChange?: (blocked: boolean) => void;
  searchQuery?: string;
  /** When true, tiles carry the menu/category/item image. */
  imageMode?: boolean;
}

/** Level bands alternate #000000 / #121212 / #1B1B1B (`Extensions.kt:1313-1320`). */
const BANDS = [
  'bg-[hsl(var(--pos-ticket-bg))]',
  'bg-[hsl(var(--pos-shell))]',
  'bg-[hsl(var(--pos-band-2))]',
];

/**
 * TSR "hierarchical" menu: stacked levels — Menus, then Categories, then each level of
 * sub-categories, then Items — each a 5-column grid, under a breadcrumb bar
 * (android-pos `fragment_menu_tsr.xml`, `TsrMenuManagerImpl.kt:48,166-180`).
 * Picking an item with modifiers replaces the levels with the modifier pane.
 */
export function TSRMenuPanel({ onAddToTicket, onTicketBlockChange, searchQuery = '', imageMode = false }: TSRMenuPanelProps) {
  const {
    menus,
    categories,
    items,
    categoryItems,
    selectedMenuId,
    setSelectedMenu,
    itemModifiers,
    modifiers,
    modifierModifierOptions,
    modifierOptions,
  } = useMenuStore();

  /** Selected category ids from the root category down. */
  const [path, setPath] = useState<number[]>([]);
  const [activeItemId, setActiveItemId] = useState<number | null>(null);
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

  const childSubcatsOf = useCallback(
    (parentId: number) =>
      categories
        .filter((c) => c.parentCategoryId === parentId)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [categories],
  );

  const getItemsForCategoryId = useCallback(
    (categoryId: number): Item[] => {
      const rows = categoryItems
        .filter((ci) => ci.categoryId === categoryId)
        .sort((a, b) => a.sortOrder - b.sortOrder);
      const seen = new Set<number>();
      const ordered: Item[] = [];
      for (const ci of rows) {
        if (seen.has(ci.itemId)) continue;
        seen.add(ci.itemId);
        const item = items.find((i) => i.id === ci.itemId);
        if (item && isAvailableOnChannelAt(item, 'visibilityPos')) ordered.push(item);
      }
      return ordered;
    },
    [categoryItems, items],
  );

  const pathCategories = path
    .map((id) => categories.find((c) => c.id === id))
    .filter((c): c is NonNullable<typeof c> => c !== undefined);
  const deepest = pathCategories[pathCategories.length - 1];
  /** Items inherit the nearest category colour on the path (items have no colour of their own). */
  const itemColor = posColor([...pathCategories].reverse().find((c) => c.color)?.color);
  const activeMenu = menus.find((m) => m.id === selectedMenuId);
  const activeItem = items.find((i) => i.id === activeItemId) ?? null;

  // Flat list of all POS-visible items in the selected menu, for search
  const allMenuItems = useMemo(() => {
    if (!selectedMenuId) return [];
    const menuCatIds = new Set(
      categories
        .filter((c) => {
          const ids = c.menuIds?.split(',').map((id) => parseInt(id.trim())).filter((id) => !isNaN(id)) ?? [];
          return ids.includes(selectedMenuId);
        })
        .map((c) => c.id),
    );
    const seen = new Set<number>();
    const result: Array<{ item: Item; categoryName: string; color: string }> = [];
    for (const ci of [...categoryItems].sort((a, b) => a.sortOrder - b.sortOrder)) {
      if (!menuCatIds.has(ci.categoryId)) continue;
      if (seen.has(ci.itemId)) continue;
      seen.add(ci.itemId);
      const item = items.find((i) => i.id === ci.itemId);
      if (!item || !isAvailableOnChannelAt(item, 'visibilityPos')) continue;
      const cat = categories.find((c) => c.id === ci.categoryId);
      result.push({
        item,
        categoryName: cat?.posDisplayName || cat?.categoryName || '',
        color: posColor(cat?.color),
      });
    }
    return result;
  }, [selectedMenuId, categories, categoryItems, items]);

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return allMenuItems.filter(
      ({ item }) =>
        item.itemName.toLowerCase().includes(q) ||
        (item.posDisplayName || '').toLowerCase().includes(q),
    );
  }, [allMenuItems, searchQuery]);

  const handleItemClick = (item: Item) => {
    if (!itemHasPopupModifiers(item.id, itemModifiers, modifiers, modifierModifierOptions, modifierOptions)) {
      onAddToTicket(item, {}, 1);
      return;
    }
    setActiveItemId(item.id);
  };

  const handleDone = (item: Item, opts: Record<number, number[]>, qty: number, specialRequest: string) => {
    onAddToTicket(item, opts, qty, specialRequest);
    setActiveItemId(null);
  };

  /** Breadcrumb: "Menu > Category > Sub Category > Item > Modifier" (`fragment_menu_tsr.xml:153-213`). */
  const crumbs = [
    activeMenu?.posDisplayName || activeMenu?.menuName,
    ...pathCategories.map((c) => c.posDisplayName || c.categoryName),
    ...(activeItem ? [activeItem.posDisplayName || activeItem.itemName, 'Modifier'] : []),
  ].filter(Boolean);

  const isSearchActive = searchQuery.trim().length > 0;

  // Levels: Menus, Categories, then a row of sub-categories under each selected category.
  type Level = { key: string; tiles: JSX.Element[] };
  const levels: Level[] = [
    {
      key: 'menus',
      tiles: menus.map((m) => (
        <NodeTile
          key={m.id}
          name={m.posDisplayName || m.menuName}
          color={posColor(m.posButtonColor)}
          image={imageMode ? m.picture : undefined}
          selected={m.id === selectedMenuId}
          onClick={() => {
            setSelectedMenu(m.id);
            setPath([]);
          }}
        />
      )),
    },
    {
      key: 'categories',
      tiles: rootCategories.map((c) => (
        <NodeTile
          key={c.id}
          name={c.posDisplayName || c.categoryName}
          color={posColor(c.color)}
          image={imageMode ? c.image : undefined}
          selected={path[0] === c.id}
          onClick={() => setPath([c.id])}
          badge={<CategoryNoteBadge category={c} className="absolute right-1 top-1" />}
        />
      )),
    },
  ];
  pathCategories.forEach((cat, depth) => {
    const subs = childSubcatsOf(cat.id);
    if (subs.length === 0) return;
    levels.push({
      key: `sub-${cat.id}`,
      tiles: subs.map((c) => (
        <NodeTile
          key={c.id}
          name={c.posDisplayName || c.categoryName}
          color={posColor(c.color || cat.color)}
          image={imageMode ? c.image : undefined}
          selected={path[depth + 1] === c.id}
          onClick={() => setPath([...path.slice(0, depth + 1), c.id])}
          badge={<CategoryNoteBadge category={c} className="absolute right-1 top-1" />}
        />
      )),
    });
  });
  const levelItems = deepest ? getItemsForCategoryId(deepest.id) : [];
  if (levelItems.length > 0) {
    levels.push({
      key: 'items',
      tiles: levelItems.map((item) => (
        <ItemTile
          key={item.id}
          item={item}
          color={itemColor}
          imageMode={imageMode}
          onPick={() => handleItemClick(item)}
        />
      )),
    });
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-[hsl(var(--pos-ticket-bg))]">
      {!isSearchActive && (
        <div className="flex h-[50px] shrink-0 items-center overflow-x-auto whitespace-nowrap bg-[hsl(var(--pos-bar))] px-[12px] text-[12px] text-white">
          {crumbs.map((c, i) => (
            <Fragment key={i}>
              {i > 0 && <span className="px-[6px] text-[hsl(var(--pos-text-muted))]">&gt;</span>}
              <span className={cn(i === crumbs.length - 1 ? 'font-medium' : 'text-[hsl(var(--pos-text-muted))]')}>{c}</span>
            </Fragment>
          ))}
        </div>
      )}

      {activeItem ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <ModifierPanel
            item={activeItem}
            categoryColor={itemColor}
            variant="tsr"
            onDone={handleDone}
            onCancel={() => setActiveItemId(null)}
            onTicketBlockChange={onTicketBlockChange}
          />
        </div>
      ) : isSearchActive ? (
        <div className="min-h-0 flex-1 space-y-[6px] overflow-y-auto p-[8px]">
          {searchResults.length === 0 ? (
            <p className="py-8 text-center text-[13px] text-[hsl(var(--pos-text-muted))]">No items match "{searchQuery}"</p>
          ) : (
            searchResults.map(({ item, categoryName, color }) => {
              const unavailable = item.stockStatus !== 'inStock';
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleItemClick(item)}
                  disabled={unavailable}
                  className={cn(
                    'relative flex w-full items-center gap-3 rounded-[5px] border-l-[10px] px-3 py-2 text-left',
                    unavailable ? POS_OUT_OF_STOCK : 'bg-[hsl(var(--pos-surface))] text-white',
                    sharing && 'px-8',
                  )}
                  style={{ borderLeftColor: color }}
                >
                  {imageMode && <Thumb image={item.itemPicture} name={item.itemName} />}
                  <div className="min-w-0">
                    <div className="truncate text-[13px]">{item.posDisplayName || item.itemName}</div>
                    {categoryName && <div className="truncate text-[11px] text-[hsl(var(--pos-text-muted))]">{categoryName}</div>}
                  </div>
                  <ItemNoteBadge item={item} />
                </button>
              );
            })
          )}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {levels.map((level, i) => (
            <div key={level.key} className={cn('px-[8px] py-[10px]', BANDS[i % BANDS.length])}>
              <div className={TSR_GRID}>{level.tiles}</div>
              {level.tiles.length === 0 && (
                <p className="py-2 text-[12px] text-[hsl(var(--pos-text-muted))]">
                  {level.key === 'categories' ? 'No categories in this menu' : 'Empty'}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Menu / category tile: solid colour with black text; selected = #B3434B8A with white text (`TsrCategoryAdapter.kt:63-80`). */
function NodeTile({
  name,
  color,
  image,
  selected,
  onClick,
  badge,
}: {
  name: string;
  color: string;
  image?: string;
  selected: boolean;
  onClick: () => void;
  badge?: JSX.Element;
}) {
  const sharing = useShareFeedback() !== null;
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        `relative ${TSR_TILE} box-border flex items-center gap-[6px] overflow-hidden rounded-[5px] px-[8px] text-left`,
        selected ? POS_SELECTED : 'text-black',
        sharing && badge && TSR_SHARE_TILE,
      )}
      style={selected ? undefined : { backgroundColor: color }}
    >
      {image && <Thumb image={image} name={name} />}
      <span className="line-clamp-3 text-[13px] leading-[1.2]">{name}</span>
      {badge}
    </button>
  );
}

/** Item tile: #2F2F34 body, 10dp category-colour bar, white 13sp, no price (`menu_item_row_tsr.xml`). */
function ItemTile({
  item,
  color,
  imageMode,
  onPick,
}: {
  item: Item;
  color: string;
  imageMode: boolean;
  onPick: () => void;
}) {
  const unavailable = item.stockStatus !== 'inStock';
  const sharing = useShareFeedback() !== null;
  return (
    <button
      type="button"
      onClick={onPick}
      disabled={unavailable}
      className={cn(
        `relative ${TSR_TILE} box-border flex items-center gap-[6px] overflow-hidden rounded-[5px] border-l-[10px] px-[8px] text-left`,
        unavailable ? POS_OUT_OF_STOCK : 'bg-[hsl(var(--pos-surface))] text-white',
        sharing && TSR_SHARE_TILE,
      )}
      style={{ borderLeftColor: color }}
    >
      {imageMode && <Thumb image={item.itemPicture} name={item.itemName} />}
      <span className="line-clamp-3 text-[13px] leading-[1.2]">{item.posDisplayName || item.itemName}</span>
      {unavailable && (
        <CircleSlash className="absolute bottom-[3px] right-[3px] h-[14px] w-[14px]" aria-label="Out of stock" />
      )}
      <ItemNoteBadge item={item} />
    </button>
  );
}

/** Image thumbnail; the area stays empty when there is no image. */
function Thumb({ image, name }: { image?: string; name: string }) {
  const [imgError, setImgError] = useState(false);
  const showImage = image && !imgError;
  return (
    <div className="h-[44px] w-[44px] shrink-0 overflow-hidden rounded-[4px]">
      {showImage && (
        <img src={image} alt={name} className="h-full w-full object-cover" onError={() => setImgError(true)} />
      )}
    </div>
  );
}
