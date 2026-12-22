import { createContext, useContext, type ReactNode } from 'react';
import { AlertCircle, Check } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useMenuStore } from '@/store/menuStore';
import {
  categoryLabel,
  categoryTarget,
  itemLabel,
  itemsTarget,
  modifierLabel,
  modifierTarget,
  optionLabel,
  optionTarget,
  targetKey,
  type FeedbackTarget,
} from '@/lib/feedbackTargets';
import type { Category, Item, Modifier, ModifierOption } from '@/types/menu';

export interface ShareFeedbackValue {
  /** targetKey(kind, id) for everything the client has already sent a note about. */
  noted: ReadonlySet<string>;
  openNote: (target: FeedbackTarget) => void;
  selectedItemIds: ReadonlySet<number>;
  toggleItem: (item: Item) => void;
}

const ShareFeedbackContext = createContext<ShareFeedbackValue | null>(null);

export const ShareFeedbackProvider = ShareFeedbackContext.Provider;

export function useShareFeedback(): ShareFeedbackValue | null {
  return useContext(ShareFeedbackContext);
}

/** The shared preview's menu (SharePreview hydrates the store with the snapshot). */
const lookup = () => useMenuStore.getState();

type Press = { stopPropagation: () => void; preventDefault: () => void };

/**
 * A span with role=button/checkbox, because badges sit inside tiles that are
 * themselves <button>s. Swallows the press so the tile doesn't react too.
 */
function BadgeButton({
  role = 'button',
  checked,
  label,
  onPress,
  className,
  children,
}: {
  role?: 'button' | 'checkbox';
  checked?: boolean;
  label: string;
  onPress: () => void;
  className?: string;
  children: ReactNode;
}) {
  const press = (e: Press) => {
    e.stopPropagation();
    e.preventDefault();
    onPress();
  };
  return (
    <span
      role={role}
      aria-checked={role === 'checkbox' ? checked : undefined}
      tabIndex={0}
      aria-label={label}
      title={label}
      onClick={press}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') press(e);
      }}
      className={cn('z-10 flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center border', className)}
    >
      {children}
    </span>
  );
}

/** `light` is for the light kiosk screens; the default suits the dark POS. */
export type BadgeTone = 'dark' | 'light';

function NoteBadge({
  ctx,
  label,
  noted,
  target,
  className,
  tone = 'dark',
}: {
  tone?: BadgeTone;
  ctx: ShareFeedbackValue;
  label: string;
  noted: boolean;
  target: () => FeedbackTarget;
  className?: string;
}) {
  return (
    <BadgeButton
      label={label}
      onPress={() => ctx.openNote(target())}
      className={cn(
        'rounded-full',
        tone === 'light'
          ? noted
            ? 'border-[#ED7C69] bg-[#ED7C69] text-white'
            : 'border-[#ED7C69] bg-white text-[#ED7C69] shadow-sm hover:bg-[#ED7C69]/10'
          : noted
            ? 'border-amber-500 bg-amber-400 text-black'
            : 'border-amber-400 bg-black/40 text-amber-400 hover:bg-amber-400/20',
        className,
      )}
    >
      <AlertCircle className="h-3.5 w-3.5" />
    </BadgeButton>
  );
}

/**
 * Item tile controls: a "!" comment button (top-right) and a selection checkbox
 * (top-left) for bulk change requests. Renders nothing outside a ShareFeedbackProvider.
 */
export function ItemNoteBadge({ item, tone }: { item: Item; tone?: BadgeTone }) {
  const ctx = useShareFeedback();
  if (!ctx) return null;
  const checked = ctx.selectedItemIds.has(item.id);
  return (
    <>
      <BadgeButton
        role="checkbox"
        checked={checked}
        label={`Select ${itemLabel(item)}`}
        onPress={() => ctx.toggleItem(item)}
        className={cn(
          'absolute left-1 top-1 h-[18px] w-[18px] rounded-[var(--aio-r-1)] border-2 shadow-sm',
          checked ? 'border-amber-500 bg-amber-400 text-black' : 'border-neutral-500 bg-white text-transparent',
        )}
      >
        <Check className="h-3.5 w-3.5" strokeWidth={3} />
      </BadgeButton>
      <NoteBadge
        ctx={ctx}
        label="Leave feedback on this item"
        noted={ctx.noted.has(targetKey('item', item.id))}
        target={() => itemsTarget(lookup(), [item])}
        tone={tone}
        className="absolute right-1 top-1"
      />
    </>
  );
}

/** Feedback button for a category. Inline; position it with `className`. Renders nothing outside a provider. */
export function CategoryNoteBadge({ category, className, tone }: { category: Category; className?: string; tone?: BadgeTone }) {
  const ctx = useShareFeedback();
  if (!ctx) return null;
  return (
    <NoteBadge
      ctx={ctx}
      label={`Leave feedback on ${categoryLabel(category)}`}
      noted={ctx.noted.has(targetKey('category', category.id))}
      target={() => categoryTarget(lookup(), category)}
      tone={tone}
      className={className}
    />
  );
}

/** Feedback button for a modifier (group). Inline; position it with `className`. Renders nothing outside a provider. */
export function ModifierNoteBadge({ modifier, className, tone }: { modifier: Modifier; className?: string; tone?: BadgeTone }) {
  const ctx = useShareFeedback();
  if (!ctx) return null;
  return (
    <NoteBadge
      ctx={ctx}
      label={`Leave feedback on ${modifierLabel(modifier)}`}
      noted={ctx.noted.has(targetKey('modifier', modifier.id))}
      target={() => modifierTarget(lookup(), modifier)}
      tone={tone}
      className={className}
    />
  );
}

/**
 * Feedback button for one modifier option; pass the modifier it is shown under.
 * Inline; position it with `className`. Renders nothing outside a provider.
 */
export function OptionNoteBadge({
  option,
  modifier,
  className,
  tone,
}: {
  option: ModifierOption;
  modifier?: Modifier;
  className?: string;
  tone?: BadgeTone;
}) {
  const ctx = useShareFeedback();
  if (!ctx) return null;
  return (
    <NoteBadge
      ctx={ctx}
      label={`Leave feedback on ${optionLabel(option)}`}
      noted={ctx.noted.has(targetKey('option', option.id))}
      target={() => optionTarget(lookup(), option, modifier)}
      tone={tone}
      className={className}
    />
  );
}
