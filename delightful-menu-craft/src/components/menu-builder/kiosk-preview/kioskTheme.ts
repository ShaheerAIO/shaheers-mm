import type { CSSProperties } from 'react';
import type { ModifierModifierOption } from '@/types/menu';
import { modifierSurchargePerUnit } from '@/lib/posPricing';

/**
 * Shared look of the kiosk preview, taken from the Android kiosk (android-kiosk, branch
 * `internal`, `kiosk/src/main/res/`). Colours are `values/colors.xml` with the default brand
 * theme (`values/themes.xml` Theme.App: color_primary = @color/orange). Type is Poppins
 * (`font/`), 16sp regular by default (`TextStyle`).
 *
 * Sizes are in the kiosk's dp. The device is portrait 1080×1920 px at 1.5 density, i.e.
 * 720×1280 dp (the 12%-high category bar fits its 154 dp cards only at ≥1280 dp). KioskPreview
 * sets `--kdp` to the px size of one dp; `dp(n)` turns a dp value into CSS.
 */
export const K = {
  primary: '#ED7C69', // orange — color_primary
  screen: '#FAFAFA', // header_bg — every screen's background
  bar: '#F3F3F3', // activity_menu_items.xml header + category bar
  white: '#FFFFFF',
  black: '#000000', // default text
  dullBlack: '#242528', // dull_black / dark_gray_color / color_sub_total
  snack: '#53575D', // snackColor — option "Add" button, option price
  grey: '#888D95', // light_gray — Optional badge, cart option lines
  disabledFill: '#E9E9F4', // button_disabled_color
  disabledEdge: '#C0C0CA', // button_disabled_border_color / button_text_disabled
  disableQty: '#B7BAC3', // disable_quantity
  red: '#D5381D', // red — Required badge until satisfied
  complete: '#66DCA7', // complete_color — badge once satisfied
  helper: 'rgba(226, 69, 69, 0.8)', // modifier_helper #CCE24545
  missing: '#F7D7D2', // modifier_missing — highlighted unsatisfied group
  line: 'rgba(0, 0, 0, 0.1)', // line_color
  divider: 'rgba(233, 233, 244, 0.4)', // divider_gray #66E9E9F4
  tabEdge: '#E9E9F4', // tab_background stroke
  pizzaAccent: '#E36720', // pizza_*_filled
  outOfStock: 'rgba(0, 0, 0, 0.55)', // out_of_stock #8C000000
} as const;

export const dp = (n: number) => `calc(var(--kdp) * ${n})`;

/** Kiosk money format: two decimals with thousands commas (`utils/Extensions.kt:427`). */
export function kioskMoney(n: number): string {
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/**
 * Kiosk line price per unit: item price plus every selected option's price
 * (`ui/main/ModifierViewActivity.kt:967`, `utils/Constants.kt:181`). Size options add to the
 * item price like any other option — the kiosk has no absolute size price.
 */
export function kioskUnitPrice(
  itemPrice: number,
  selectedOptions: Record<number, number[]>,
  modifierModifierOptions: ModifierModifierOption[],
): number {
  return Math.max(0, itemPrice + modifierSurchargePerUnit(selectedOptions, modifierModifierOptions));
}

/** Footer button size (`FooterButton`: 18sp, 38dp × 14dp padding). */
export const footerButton: CSSProperties = { fontSize: dp(18), padding: `${dp(14)} ${dp(38)}` };
