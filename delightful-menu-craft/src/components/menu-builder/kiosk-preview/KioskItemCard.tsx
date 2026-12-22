import type { Item } from '@/types/menu';
import { ItemNoteBadge } from '@/contexts/ShareFeedbackContext';
import { K, dp, kioskMoney } from './kioskTheme';
import { KImage } from './kioskUi';

interface KioskItemCardProps {
  item: Item;
  /** Sized items at $0 show no price (MenuItemAdapter.kt:85). */
  hidePrice: boolean;
  onClick: () => void;
}

/**
 * Kiosk item tile (`res/layout/food_item.xml`, `adapters/menu/MenuItemAdapter.kt`): a square
 * card (height = width) on the screen colour, image filling the top, 12sp medium name in two
 * centred lines, 12sp coral price. Out of stock covers the tile with "Out of stock" and makes
 * it untappable.
 */
export function KioskItemCard({ item, hidePrice, onClick }: KioskItemCardProps) {
  const isUnavailable = item.stockStatus !== 'inStock';

  return (
    <div className="relative" style={{ margin: `${dp(10)} ${dp(5)}` }}>
      <button
        type="button"
        onClick={onClick}
        disabled={isUnavailable}
        className="relative flex aspect-square w-full flex-col overflow-hidden text-left disabled:cursor-not-allowed"
        style={{
          background: K.screen,
          borderRadius: dp(8),
          padding: `${dp(8)} 0`,
          boxShadow: `0 ${dp(1)} ${dp(3)} rgba(0,0,0,0.14)`,
        }}
      >
        <KImage
          src={item.kioskItemImage}
          alt={item.itemName}
          fit="contain"
          style={{ margin: `${dp(6)} ${dp(6)} ${dp(3)}`, minHeight: 0, flex: 1, width: `calc(100% - ${dp(12)})` }}
        />
        <span
          className="line-clamp-2 text-center"
          style={{
            margin: `${dp(5)} ${dp(20)} ${dp(3)}`,
            fontSize: dp(12),
            fontWeight: 500,
            lineHeight: 1.25,
            minHeight: '2.5em',
            color: K.black,
          }}
        >
          {item.itemName}
        </span>
        {!hidePrice && (
          <span className="text-center" style={{ margin: `0 ${dp(20)} ${dp(3)}`, fontSize: dp(12), color: K.primary }}>
            ${kioskMoney(item.itemPrice)}
          </span>
        )}
        {isUnavailable && (
          <span
            className="absolute inset-0 flex items-center justify-center text-center"
            style={{ background: K.outOfStock, color: K.white, fontSize: dp(22), fontWeight: 500 }}
          >
            Out of stock
          </span>
        )}
      </button>
      <ItemNoteBadge item={item} tone="light" />
    </div>
  );
}
