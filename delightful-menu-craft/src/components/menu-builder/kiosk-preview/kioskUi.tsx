import { useState, type CSSProperties, type ReactNode } from 'react';
import type { PizzaSide } from '@/lib/pizza';
import { K, dp } from './kioskTheme';

/** Kiosk button (`drawable/button_primary*.xml`): 10dp radius, coral fill or white with a coral edge. */
export function KButton({
  variant,
  disabled = false,
  dimmed = false,
  onClick,
  children,
  style,
}: {
  variant: 'primary' | 'outline';
  /** Disabled state of the real button. */
  disabled?: boolean;
  /** Clickable but drawn with button_primary_disabled (Add to cart before required picks). */
  dimmed?: boolean;
  onClick?: () => void;
  children: ReactNode;
  style?: CSSProperties;
}) {
  const grey = disabled || dimmed;
  const base: CSSProperties =
    variant === 'primary'
      ? { background: grey ? K.disabledFill : K.primary, color: disabled ? K.disabledEdge : K.white }
      : {
          background: disabled ? K.disabledFill : K.white,
          color: disabled ? K.disabledEdge : K.primary,
          boxShadow: `inset 0 0 0 ${dp(1)} ${disabled ? K.disabledEdge : K.primary}`,
        };
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="shrink-0 whitespace-nowrap text-center disabled:cursor-not-allowed"
      style={{ borderRadius: dp(10), padding: `${dp(12)} ${dp(24)}`, fontSize: dp(16), ...base, ...style }}
    >
      {children}
    </button>
  );
}

/** Footer bar (`FooterParent`): white, raised, 50dp padding, buttons at either end. */
export function KFooter({ left, right }: { left?: ReactNode; right?: ReactNode }) {
  return (
    <div
      className="flex shrink-0 items-center justify-between"
      style={{ background: K.white, padding: dp(50), boxShadow: `0 ${dp(-2)} ${dp(12)} rgba(0,0,0,0.12)` }}
    >
      <div>{left}</div>
      <div>{right}</div>
    </div>
  );
}

/** "Go back" (`layout/button_go_back.xml`): coral arrow + 20sp medium label. */
export function KGoBack({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-center self-start"
      style={{ marginLeft: dp(6), marginTop: dp(22), padding: dp(8), borderRadius: dp(8), color: K.primary }}
    >
      <svg viewBox="0 0 40 40" style={{ width: dp(30), height: dp(30) }} aria-hidden>
        <path
          fill="currentColor"
          d="M12.755,21.137L20.532,29.044C20.756,29.271 20.867,29.537 20.864,29.842C20.861,30.147 20.743,30.418 20.509,30.656C20.276,30.877 20.012,30.992 19.716,31C19.421,31.007 19.157,30.893 18.924,30.656L9.385,20.958C9.244,20.815 9.145,20.664 9.087,20.505C9.029,20.346 9,20.175 9,19.99C9,19.806 9.029,19.634 9.087,19.476C9.145,19.317 9.244,19.166 9.385,19.023L18.924,9.325C19.132,9.113 19.39,9.005 19.698,9C20.005,8.995 20.276,9.104 20.509,9.325C20.743,9.562 20.859,9.835 20.859,10.143C20.859,10.451 20.743,10.723 20.509,10.96L12.755,18.843H29.872C30.192,18.843 30.46,18.953 30.676,19.173C30.892,19.392 31,19.665 31,19.99C31,20.316 30.892,20.588 30.676,20.808C30.46,21.028 30.192,21.137 29.872,21.137H12.755Z"
        />
      </svg>
      <span style={{ marginLeft: dp(5), fontSize: dp(20), fontWeight: 500 }}>Go back</span>
    </button>
  );
}

/** Round quantity button (`drawable/ic_quantity_plus.xml` / `_disabled.xml`). */
export function KQtyButton({
  kind,
  size,
  disabled = false,
  onClick,
  label,
}: {
  kind: 'plus' | 'minus';
  size: number;
  disabled?: boolean;
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className="shrink-0 disabled:cursor-not-allowed"
      style={{ width: dp(size), height: dp(size) }}
    >
      <svg viewBox="0 0 76 76" className="h-full w-full" aria-hidden>
        <circle
          cx="38"
          cy="38"
          r="36"
          fill={disabled ? 'none' : K.primary}
          stroke={disabled ? K.disabledEdge : K.primary}
          strokeWidth="3.4"
        />
        <path
          d={kind === 'plus' ? 'M28 37.5h19M37.5 28v19' : 'M28 37.5h19'}
          stroke={disabled ? K.disabledEdge : K.white}
          strokeWidth="2.2"
          strokeLinecap="round"
        />
      </svg>
    </button>
  );
}

/** Small outlined ± used on quantity option rows (`layout_modifier_quantity_row.xml`, 25dp). */
export function KSmallQty({
  kind,
  disabled,
  onClick,
  label,
}: {
  kind: 'plus' | 'minus';
  disabled: boolean;
  onClick: () => void;
  label: string;
}) {
  const color = disabled ? K.disableQty : K.snack;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className="flex shrink-0 items-center justify-center rounded-full disabled:cursor-not-allowed"
      style={{ width: dp(25), height: dp(25), boxShadow: `inset 0 0 0 ${dp(1)} ${color}`, color }}
    >
      <svg viewBox="0 0 24 24" style={{ width: dp(14), height: dp(14) }} aria-hidden>
        <path
          d={kind === 'plus' ? 'M5 12h14M12 5v14' : 'M5 12h14'}
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </svg>
    </button>
  );
}

/**
 * The kiosk's pizza icons (`drawable/pizza_full.xml`, `pizza_left.xml`, `pizza_right.xml` and their
 * `_filled` versions): a black line pizza, drawn solid with an orange accent when chosen.
 */
export function PizzaIcon({ side, filled }: { side: PizzaSide; filled: boolean }) {
  const stroke = filled ? K.pizzaAccent : K.black;
  const half = side !== 'full';
  // Half icons are drawn as the matching half of the whole pizza.
  const viewBox = side === 'left' ? '0 0 36 72' : side === 'right' ? '36 0 36 72' : '0 0 72 72';
  return (
    <svg viewBox={viewBox} className="h-full w-full" aria-hidden>
      <circle cx="36" cy="36" r="32" fill={filled ? stroke : 'none'} fillOpacity={filled ? 0.15 : 0} stroke={stroke} strokeWidth="4.8" />
      <circle cx="36" cy="36" r="23" fill="none" stroke={stroke} strokeWidth="2.9" />
      <circle cx="27" cy="25" r="3" fill={filled ? stroke : 'none'} stroke={stroke} strokeWidth="1.9" />
      <circle cx="23" cy="38" r="3" fill={filled ? stroke : 'none'} stroke={stroke} strokeWidth="1.9" />
      <circle cx="45" cy="22" r="3" fill={filled ? stroke : 'none'} stroke={stroke} strokeWidth="1.9" />
      <circle cx="47" cy="44" r="3" fill={filled ? stroke : 'none'} stroke={stroke} strokeWidth="1.9" />
      {half && <line x1="36" y1="2" x2="36" y2="70" stroke={stroke} strokeWidth="4" />}
    </svg>
  );
}

/** Menu image. The area stays empty when there is no image, or it fails to load. */
export function KImage({
  src,
  alt,
  fit = 'cover',
  style,
}: {
  src?: string;
  alt: string;
  fit?: 'cover' | 'contain';
  style?: CSSProperties;
}) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <div style={style} />;
  return (
    <img
      src={src}
      alt={alt}
      onError={() => setFailed(true)}
      style={{ objectFit: fit, ...style }}
    />
  );
}

/** Popup over the kiosk screen: dimmed backdrop, white card. Tapping the backdrop closes it. */
export function KPopup({
  label,
  onClose,
  children,
  style,
}: {
  label: string;
  onClose: () => void;
  children: ReactNode;
  style?: CSSProperties;
}) {
  return (
    <div
      className="absolute inset-0 z-20 flex items-center justify-center"
      style={{ background: 'rgba(0,0,0,0.5)', padding: dp(40) }}
      onClick={onClose}
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
    >
      <div
        role="dialog"
        aria-label={label}
        className="flex max-h-full w-full flex-col overflow-hidden"
        style={{ background: K.white, borderRadius: dp(20), padding: dp(30), ...style }}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}
