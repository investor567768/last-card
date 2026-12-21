import { num, shape, WHOT, SPECIAL_NAME, SHAPES } from "../lib/rules";

const INK = "#9b2c2c";

export function ShapeIcon({ s, size = 40 }: { s: number; size?: number }) {
  const name = SHAPES[s];
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-label={name}>
      {name === "circle" && <circle cx="20" cy="20" r="14" fill={INK} />}
      {name === "triangle" && <polygon points="20,5 35,33 5,33" fill={INK} />}
      {name === "cross" && (
        <g fill={INK}>
          <rect x="15" y="4" width="10" height="32" rx="1.5" />
          <rect x="4" y="15" width="32" height="10" rx="1.5" />
        </g>
      )}
      {name === "square" && <rect x="7" y="7" width="26" height="26" rx="2" fill={INK} />}
      {name === "star" && (
        <polygon
          points="20,3 24.7,14.6 37,15.2 27.4,23 30.6,35 20,28.2 9.4,35 12.6,23 3,15.2 15.3,14.6"
          fill={INK}
        />
      )}
      {name === "whot" && (
        <text x="20" y="25" textAnchor="middle" fontSize="12" fontWeight="600" fill={INK} fontFamily="Inter, sans-serif">
          WHOT
        </text>
      )}
      <title>{name}</title>
    </svg>
  );
}

export function Card({
  c,
  playable,
  dim,
  onClick,
  small,
  called,
  fresh,
}: {
  c: number;
  playable?: boolean;
  dim?: boolean;
  onClick?: () => void;
  small?: boolean;
  called?: number;
  fresh?: boolean;
}) {
  const n = num(c);
  const s = shape(c);
  const label = n === WHOT ? "Whot" : SPECIAL_NAME[n];
  const SHORT: Record<number, string> = { 1: "HOLD", 2: "PICK 2", 5: "PICK 3", 8: "SUSPEND", 14: "MARKET" };
  const short = SHORT[n];
  return (
    <button
      type="button"
      className={`card face${small ? " small" : ""}${playable ? " playable" : ""}${dim ? " dim" : ""}${fresh ? " fresh" : ""}`}
      onClick={onClick}
      disabled={!onClick}
      aria-label={n === WHOT ? "Whot 20" : `${SHAPES[s]} ${n}`}
    >
      <span className="corner tl">{n}</span>
      <span className="pip">
        <ShapeIcon s={s} size={small ? 30 : 44} />
      </span>
      {label && <span className="tag">{label}</span>}
      {short && <span className="tag-short">{short}</span>}
      <span className="corner br">{n}</span>
      {called !== undefined && called < 5 && (
        <span className="called">
          asks for <ShapeIcon s={called} size={14} />
        </span>
      )}
    </button>
  );
}

export function CardBack({ small, label }: { small?: boolean; label?: string }) {
  return (
    <div className={`card back${small ? " small" : ""}`}>
      <span className="mono">{label ?? "LC"}</span>
    </div>
  );
}
