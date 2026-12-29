/**
 * Tile geometry and colour rules for the POS preview, taken from the Android POS register
 * (android-pos, branch `internal`). dp/sp are rendered 1:1 as CSS px.
 */

/** QSR item tile: 101×49dp (`qsr_item_layout.xml`). */
export const QSR_ITEM_TILE = 'w-[101px] h-[49px]';

/** QSR modifier group + option tile: 100×58dp (`qsr_modifier_new_view_layout.xml`, `qsr_mod_opt_layouut.xml`). */
export const QSR_MOD_TILE = 'w-[100px] h-[58px]';

/** QSR multiplier (quantity) option tile: 94×58dp (`qsr_mod_multi_layout.xml`). */
export const QSR_MOD_MULTI_TILE = 'w-[94px] h-[58px]';

/** TSR menu / category / item tile: 162×77px (`TsrCategoryAdapter.kt:50-51`). Shrinks to fit 5 columns. */
export const TSR_TILE = 'w-full max-w-[162px] h-[77px]';

/** TSR modifier group tile: 162×100px (`TsrModifierGroupAdapter.kt:69-97`). */
export const TSR_MOD_GROUP_TILE = 'w-full max-w-[162px] h-[100px]';

/**
 * Client share page only: tiles grow and keep a clear top strip for the feedback badge, so it
 * never covers a name or the quantity buttons.
 */
export const QSR_SHARE_TILE = 'h-[86px] pt-[25px]';
export const TSR_SHARE_TILE = 'h-[84px] pt-[25px]';

/** TSR levels are 5-column grids (`TsrMenuManagerImpl.kt:48`). */
export const TSR_GRID = 'grid grid-cols-[repeat(5,minmax(0,162px))] gap-x-[7px] gap-y-[10px]';

/** Selected tile: selected_state_color #B3434B8A with a 2dp #9AA4D9 stroke. */
export const POS_SELECTED =
  'bg-[hsl(var(--pos-selected)/0.7)] shadow-[inset_0_0_0_2px_hsl(var(--pos-tertiary))] text-white';

/** Out of stock: #37383D fill, 8dp radius, #6D6D74 text (`out_of_stock_bg1.xml`). */
export const POS_OUT_OF_STOCK =
  'bg-[hsl(var(--pos-oos-bg))] text-[hsl(var(--pos-oos-text))] rounded-[8px] cursor-not-allowed';

/** QSR fallback when a category has no colour (`QsrMenuFragment.kt:1603`). */
export const POS_FALLBACK_CATEGORY_COLOR = '#FF7B42';

/**
 * Category / menu button colour as the POS resolves it: empty → fallback, unparseable → #FF1100
 * (`utils/Extensions.kt:379-385`). Android's #AARRGGBB is converted to CSS #RRGGBBAA.
 */
export function posColor(raw: string | null | undefined, fallback = POS_FALLBACK_CATEGORY_COLOR): string {
  const v = (raw ?? '').trim();
  if (!v) return fallback;
  if (/^#[0-9a-f]{6}$/i.test(v)) return v;
  if (/^#[0-9a-f]{8}$/i.test(v)) return `#${v.slice(3)}${v.slice(1, 3)}`;
  return '#FF1100';
}

/** Colour at a given alpha (QSR item and option tiles use the category colour at 30%). */
export function posTint(color: string, percent: number): string {
  return `color-mix(in srgb, ${color} ${percent}%, transparent)`;
}

/** Colour lightened toward white (TSR sub-group bars +20%, option bars +40%). */
export function posLighten(color: string, percent: number): string {
  return `color-mix(in srgb, ${color}, white ${percent}%)`;
}

/** Option price label: `"+ $" + formatToUS(price)` (`QsrModifierOptionAdapter.kt`). */
export function posOptionPrice(price: number): string {
  return `+ $${price.toFixed(2)}`;
}
