// The home page's market board: a seat's price moving through one game, with
// the cards that moved it pinned on the line. It is an illustration, labelled
// as such, drawn from a typical game.
const PTS = [0.05, 0.05, 0.047, 0.056, 0.052, 0.049, 0.061, 0.058, 0.066, 0.06, 0.071, 0.079];
const PINS: Record<number, { text: string; tone: "up" | "down" | "gold" }> = {
  2: { text: "THEY PLAY PICK TWO", tone: "down" },
  3: { text: "YOU PLAY PICK THREE", tone: "up" },
  6: { text: "WHOT → STAR", tone: "gold" },
  8: { text: "GENERAL MARKET", tone: "up" },
  11: { text: "LAST CARD", tone: "gold" },
};

export function DemoBoard() {
  const W = 520;
  const H = 190;
  const pad = 14;
  const min = 0.04;
  const max = 0.085;
  const x = (i: number) => pad + (i * (W - 2 * pad)) / (PTS.length - 1);
  const y = (v: number) => H - pad - ((v - min) * (H - 2 * pad)) / (max - min);
  const line = PTS.map((v, i) => `${x(i)},${y(v)}`).join(" ");
  const area = `${x(0)},${H - pad} ${line} ${x(PTS.length - 1)},${H - pad}`;
  return (
    <div className="board-demo">
      <div className="bd-head">
        <span className="bd-title">TABLE #2051</span>
        <span className="muted small">example game</span>
        <span className="bd-live">
          <span className="dot-live" /> private rollup
        </span>
      </div>
      <div className="bd-quotes">
        <div>
          <span className="bd-label">YOUR SEAT</span>
          <span className="bd-price">0.0790</span>
          <span className="tick up">▲ 58.0%</span>
        </div>
        <div>
          <span className="bd-label">THEIR SEAT</span>
          <span className="bd-price dim">0.0210</span>
          <span className="tick down">▼ 58.0%</span>
        </div>
        <div>
          <span className="bd-label">TABLE</span>
          <span className="bd-price dim">0.1000</span>
          <span className="tick">SOL</span>
        </div>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="bd-chart">
        <defs>
          <linearGradient id="bdFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#3ddc97" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#4cc38a" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0.05, 0.065, 0.08].map((g) => (
          <g key={g}>
            <line x1={pad} x2={W - pad} y1={y(g)} y2={y(g)} className="bd-grid" />
            <text x={W - pad} y={y(g) - 4} textAnchor="end" className="bd-axis">
              {g.toFixed(3)}
            </text>
          </g>
        ))}
        <polygon points={area} fill="url(#bdFill)" />
        <polyline points={line} className="bd-line" />
        {Object.entries(PINS).map(([k, p]) => {
          const i = Number(k);
          const above = p.tone !== "down";
          const ty = above ? y(PTS[i]) - 16 : y(PTS[i]) + 24;
          return (
            <g key={k}>
              <circle cx={x(i)} cy={y(PTS[i])} r="3.5" className={`bd-pin ${p.tone}`} />
              <text x={i === PTS.length - 1 ? x(i) - 8 : x(i)} y={ty} textAnchor={i === PTS.length - 1 ? "end" : "middle"} className={`bd-pin-text ${p.tone}`}>
                {p.text}
              </text>
            </g>
          );
        })}
        <circle cx={x(PTS.length - 1)} cy={y(PTS[PTS.length - 1])} r="5" className="bd-now" />
      </svg>
      <div className="bd-foot">
        <span className="bd-sell">SELL MY SEAT @ 0.0790</span>
        <span className="muted small">your hand: sealed · only you can read it</span>
      </div>
    </div>
  );
}
