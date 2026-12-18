import { createContext, useContext } from 'react';
import { AlertCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { Item } from '@/types/menu';

export interface ShareFeedbackValue {
  notedItemIds: Set<number>;
  openItemNote: (item: Item) => void;
}

const ShareFeedbackContext = createContext<ShareFeedbackValue | null>(null);

export const ShareFeedbackProvider = ShareFeedbackContext.Provider;

export function useShareFeedback(): ShareFeedbackValue | null {
  return useContext(ShareFeedbackContext);
}

/** Small "!" button for item tiles. Renders nothing outside a ShareFeedbackProvider.
 *  Uses a span (role=button) because tiles are themselves <button>s. */
export function ItemNoteBadge({ item }: { item: Item }) {
  const ctx = useShareFeedback();
  if (!ctx) return null;
  const noted = ctx.notedItemIds.has(item.id);
  const open = (e: { stopPropagation: () => void; preventDefault: () => void }) => {
    e.stopPropagation();
    e.preventDefault();
    ctx.openItemNote(item);
  };
  return (
    <span
      role="button"
      tabIndex={0}
      aria-label="Leave feedback on this item"
      title="Leave feedback on this item"
      onClick={open}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') open(e);
      }}
      className={cn(
        'absolute right-1 top-1 z-10 flex h-5 w-5 cursor-pointer items-center justify-center rounded-full border',
        noted
          ? 'border-amber-500 bg-amber-400 text-black'
          : 'border-amber-400 bg-black/40 text-amber-400 hover:bg-amber-400/20',
      )}
    >
      <AlertCircle className="h-3.5 w-3.5" />
    </span>
  );
}
