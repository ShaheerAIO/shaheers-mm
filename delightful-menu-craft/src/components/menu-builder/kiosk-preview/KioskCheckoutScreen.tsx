import { useMemo } from 'react';
import { useMenuStore } from '@/store/menuStore';
import { effectiveItemTaxRate } from '@/lib/tax';
import { K, dp, footerButton, kioskMoney, kioskUnitPrice } from './kioskTheme';
import { KButton, KFooter, KGoBack } from './kioskUi';
import type { CartLine } from './KioskPreview';

interface KioskCheckoutScreenProps {
  lines: CartLine[];
  subtotal: number;
  onBack: () => void;
  onProceed: () => void;
}

/**
 * Kiosk payment summary (`res/layout/activity_pay_by_card.xml`, `layoutCheckout`): a white
 * 20dp-radius card with Subtotal / Tax / Total due, an Estimated prep time card, and
 * "Proceed to payment". The tip picker above it only shows when the restaurant turns tips on,
 * which the menu file doesn't say, so it's left out. Tax uses the same per-item rates as the
 * POS preview.
 */
export function KioskCheckoutScreen({ lines, subtotal, onBack, onProceed }: KioskCheckoutScreenProps) {
  const { modifierModifierOptions, customTaxes, taxRate } = useMenuStore();

  const tax = useMemo(() => {
    const raw = lines.reduce((s, l) => {
      const base = kioskUnitPrice(l.item.itemPrice, l.selectedOptions, modifierModifierOptions) * l.qty;
      return s + base * (effectiveItemTaxRate(l.item, customTaxes, taxRate) / 100);
    }, 0);
    return Math.round(raw * 100) / 100;
  }, [lines, modifierModifierOptions, customTaxes, taxRate]);

  const total = Math.round((subtotal + tax) * 100) / 100;

  // Items cook in parallel, so the order's prep time is the slowest item's.
  const prepTime = useMemo(() => lines.reduce((max, l) => Math.max(max, l.item.preparationTime || 0), 0), [lines]);

  const row = (label: string, value: number, strong = false) => (
    <div className="flex items-center justify-between" style={{ marginTop: strong ? dp(20) : dp(16), fontWeight: strong ? 600 : 400 }}>
      <span style={{ fontSize: dp(18) }}>{label}</span>
      <span className="tabular-nums" style={{ fontSize: dp(20) }}>
        ${kioskMoney(value)}
      </span>
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col" style={{ background: K.screen }}>
      <KGoBack onClick={onBack} />
      <div className="min-h-0 flex-1 overflow-y-auto" style={{ padding: `${dp(150)} ${dp(40)} ${dp(20)}` }}>
        <div style={{ background: K.white, borderRadius: dp(20), padding: `${dp(4)} ${dp(28)} ${dp(20)}` }}>
          {row('Subtotal', subtotal)}
          {row('Tax', tax)}
          {row('Total due', total, true)}
        </div>
        {prepTime > 0 && (
          <div
            className="flex items-center justify-between"
            style={{ background: K.white, borderRadius: dp(10), padding: `${dp(20)} ${dp(28)}`, marginTop: dp(20) }}
          >
            <span style={{ fontSize: dp(18), fontWeight: 600 }}>Estimated prep time</span>
            <span className="tabular-nums" style={{ fontSize: dp(20) }}>
              {prepTime} mins
            </span>
          </div>
        )}
      </div>
      <KFooter
        right={
          <KButton variant="primary" onClick={onProceed} style={footerButton}>
            Proceed to payment
          </KButton>
        }
      />
    </div>
  );
}

/**
 * Payment done (`activity_pay_by_card.xml`, `layoutPaymentDone`). The kiosk moves on by itself;
 * the preview needs a button to start again.
 */
export function KioskConfirmationScreen({ onNewOrder }: { onNewOrder: () => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center text-center" style={{ background: K.screen, gap: dp(10) }}>
      <svg viewBox="0 0 24 24" style={{ width: dp(120), height: dp(120) }} fill="none" stroke={K.primary} strokeWidth="1.5" aria-hidden>
        <circle cx="12" cy="12" r="10" />
        <path d="m7.5 12.5 3 3 6-6.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span style={{ fontSize: dp(26), fontWeight: 500, color: K.primary }}>Payment successful</span>
      <KButton variant="primary" onClick={onNewOrder} style={{ ...footerButton, marginTop: dp(40) }}>
        Start new order
      </KButton>
    </div>
  );
}
