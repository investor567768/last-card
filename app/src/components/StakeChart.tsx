// Your seat's live quote over the game, drawn like a price chart. Every card
// played and every forced pick moves it.
export interface Point {
  v: number; // your seat's quote in SOL
  label?: string; // what moved it
}

export function StakeChart({ points, start, pot, oppQuote, oppLabel }: { points: Point[]; start: number; pot: number; oppQuote: number; oppLabel: string }) {
  const W = 560;
  const H = 92;
  const pad = 6;
  const pts = points.length ? points : [{ v: start }];
  const max = Math.max(pot, ...pts.map((p) => p.v));
  const min = 0;
  const x = (i: number) => pad + (i * (W - 2 * pad)) / Math.max(pts.length - 1, 1);
  const y = (v: number) => H - pad - ((v - min) * (H - 2 * pad)) / Math.max(max - min, 1e-9);
  const line = pts.map((p, i) => `${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ");
  const area = `${x(0)},${H - pad} ${line} ${x(pts.length - 1)},${H - pad}`;
  const last = pts[pts.length - 1].v;
  const change = start ? ((last - start) / start) * 100 : 0;
  const up = last >= start;
  const lastLabel = [...pts].reverse().find((p) => p.label)?.label;

  return (
    <div className="chart">
      <div className="chart-head">
        <span className="chart-title">Price of your seat</span>
        <span className={`delta ${up ? "up" : "down"}`}>
          {up ? "▲" : "▼"} {Math.abs(change).toFixed(1)}%
        </span>
        {lastLabel && <span className="muted small chart-why">{lastLabel}</span>}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="chart-svg">
        <defs>
          <linearGradient id="fillUp" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#4cc38a" stopOpacity="0.35" />
            <stop offset="100%" stopColor="#4cc38a" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="fillDown" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#e5604f" stopOpacity="0.35" />
            <stop offset="100%" stopColor="#e5604f" stopOpacity="0" />
          </linearGradient>
        </defs>
        <line x1={pad} x2={W - pad} y1={y(start)} y2={y(start)} className="chart-base" />
        <polygon points={area} fill={up ? "url(#fillUp)" : "url(#fillDown)"} />
        <polyline points={line} fill="none" stroke={up ? "#4cc38a" : "#e5604f"} strokeWidth="2" vectorEffect="non-scaling-stroke" />
        <circle cx={x(pts.length - 1)} cy={y(last)} r="3.5" fill={up ? "#4cc38a" : "#e5604f"} />
      </svg>
      <div className="chart-foot muted small">
        <span>bought at {start.toFixed(3)}</span>
        <span>
          {oppLabel} seat {oppQuote.toFixed(4)} · pot {pot.toFixed(3)}
        </span>
      </div>
    </div>
  );
}
