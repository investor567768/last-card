import { useEffect, useState } from "react";

// The home page's market board: one example game replayed on a loop. Each move
// drops the real card on the line, the seat prices move with it, and every card
// on the chart says what happened when you hover or tap it. Example numbers at
// the default stake (0.01 SOL each, 0.02 on the table).
type Step = { v: number; card: string; shape: "circle" | "triangle" | "cross" | "square" | "star" | "whot"; who: "you" | "they" | "deal"; text: string };
const TABLE = 0.02;
const STEPS: Step[] = [
  { v: 0.01, card: "", shape: "whot", who: "deal", text: "VRF deals five sealed cards each" },
  { v: 0.0098, card: "7", shape: "circle", who: "they", text: "They play Circle 7" },
  { v: 0.0131, card: "2", shape: "circle", who: "you", text: "You play Pick Two · they pick 2 · +0.0020 SOL to you" },
  { v: 0.0119, card: "20", shape: "whot", who: "they", text: "They play Whot and ask for Star" },
  { v: 0.0163, card: "5", shape: "star", who: "you", text: "You play Pick Three · they pick 3 · +0.0030 SOL to you" },
  { v: 0.0139, card: "14", shape: "star", who: "they", text: "They play General Market · you pick 1 · −0.0010 SOL" },
  { v: 0.0151, card: "1", shape: "star", who: "you", text: "You play Hold On and go again" },
  { v: 0.0162, card: "8", shape: "star", who: "you", text: "You play Star 8" },
  { v: 0.0169, card: "", shape: "whot", who: "they", text: "They go to market" },
  { v: 0.0181, card: "3", shape: "star", who: "you", text: "You play Star 3 · last card!" },
];
const INK = "#9b2c2c";

function Glyph({ shape, x, y, s }: { shape: Step["shape"]; x: number; y: number; s: number }) {
  const h = s / 2;
  if (shape === "circle") return <circle cx={x} cy={y} r={h * 0.8} fill={INK} />;
  if (shape === "triangle") return <polygon points={`${x},${y - h} ${x + h},${y + h * 0.8} ${x - h},${y + h * 0.8}`} fill={INK} />;
  if (shape === "square") return <rect x={x - h * 0.8} y={y - h * 0.8} width={h * 1.6} height={h * 1.6} fill={INK} />;
  if (shape === "cross")
    return (
      <g fill={INK}>
        <rect x={x - h * 0.3} y={y - h} width={h * 0.6} height={s} />
        <rect x={x - h} y={y - h * 0.3} width={s} height={h * 0.6} />
      </g>
    );
  if (shape === "star")
    return (
      <polygon
        fill={INK}
        points={[0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
          .map((i) => {
            const r = i % 2 ? h * 0.42 : h;
            const a = -Math.PI / 2 + (i * Math.PI) / 5;
            return `${x + r * Math.cos(a)},${y + r * Math.sin(a)}`;
          })
          .join(" ")}
      />
    );
  return (
    <text x={x} y={y + 3} textAnchor="middle" fontSize={s * 0.5} fontWeight={700} fill={INK} fontFamily="Inter, sans-serif">
      W
    </text>
  );
}

export function DemoBoard() {
  const [k, setK] = useState(0);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setK((x) => (x >= STEPS.length - 1 ? 0 : x + 1)), k >= STEPS.length - 1 ? 3200 : 1150);
    return () => clearTimeout(t);
  }, [k]);

  const W = 520;
  const H = 200;
  const padL = 34;
  const padR = 18;
  const padT = 34;
  const padB = 22;
  const min = 0.008;
  const max = 0.02;
  const x = (i: number) => padL + (i * (W - padL - padR)) / (STEPS.length - 1);
  const y = (v: number) => H - padB - ((v - min) * (H - padT - padB)) / (max - min);
  const shown = STEPS.slice(0, k + 1);
  const line = shown.map((s, i) => `${x(i)},${y(s.v)}`).join(" ");
  const area = `${x(0)},${H - padB} ${line} ${x(k)},${H - padB}`;
  const cur = STEPS[k];
  const mine = cur.v;
  const theirs = TABLE - mine;
  const pct = (v: number) => ((v - 0.01) / 0.01) * 100;
  const tip = hover !== null ? STEPS[hover] : null;

  return (
    <div className="board-demo">
      <div className="bd-head">
        <span className="bd-title">TABLE #2051</span>
        <span className="muted small">example game, replaying</span>
        <span className="bd-live">
          <span className="dot-live" /> private rollup
        </span>
      </div>
      <div className="bd-quotes">
        <div>
          <span className="bd-label">YOUR SEAT</span>
          <span className="bd-price">{mine.toFixed(4)}</span>
          <span className={`tick ${pct(mine) >= 0 ? "up" : "down"}`}>
            {pct(mine) >= 0 ? "▲" : "▼"} {Math.abs(pct(mine)).toFixed(1)}%
          </span>
        </div>
        <div>
          <span className="bd-label">THEIR SEAT</span>
          <span className="bd-price dim">{theirs.toFixed(4)}</span>
          <span className={`tick ${pct(theirs) >= 0 ? "up" : "down"}`}>
            {pct(theirs) >= 0 ? "▲" : "▼"} {Math.abs(pct(theirs)).toFixed(1)}%
          </span>
        </div>
        <div>
          <span className="bd-label">TABLE</span>
          <span className="bd-price dim">{TABLE.toFixed(4)}</span>
          <span className="tick">SOL</span>
        </div>
      </div>
      <div className="bd-wrap">
        <svg viewBox={`0 0 ${W} ${H}`} className="bd-chart" onMouseLeave={() => setHover(null)}>
          <defs>
            <linearGradient id="bdFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#3ddc97" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#3ddc97" stopOpacity="0" />
            </linearGradient>
          </defs>
          {[0.01, 0.014, 0.018].map((g) => (
            <g key={g}>
              <line x1={padL} x2={W - padR} y1={y(g)} y2={y(g)} className="bd-grid" />
              <text x={padL - 6} y={y(g) + 3} textAnchor="end" className="bd-axis">
                {g.toFixed(3)}
              </text>
            </g>
          ))}
          <polygon points={area} fill="url(#bdFill)" />
          <polyline points={line} className="bd-line2" />
          {shown.map((s, i) =>
            s.card || s.who !== "deal" ? (
              <g
                key={i}
                className={`bd-card ${i === k ? "new" : ""}`}
                onMouseEnter={() => setHover(i)}
                onClick={() => setHover(i)}
                style={{ cursor: "pointer" }}
              >
                <rect
                  x={x(i) - 9}
                  y={y(s.v) - 30}
                  width={18}
                  height={24}
                  rx={3}
                  fill="#f6eedd"
                  stroke={s.who === "you" ? "#59e3a7" : "#ff7a66"}
                  strokeWidth={1.5}
                />
                {s.card ? (
                  <>
                    <text x={x(i) - 6} y={y(s.v) - 21} fontSize={6.5} fontWeight={700} fill={INK} fontFamily="Inter, sans-serif">
                      {s.card}
                    </text>
                    <Glyph shape={s.shape} x={x(i)} y={y(s.v) - 14} s={8} />
                  </>
                ) : (
                  <text x={x(i)} y={y(s.v) - 15} textAnchor="middle" fontSize={7} fill={INK} fontFamily="Inter, sans-serif">
                    +1
                  </text>
                )}
                <circle cx={x(i)} cy={y(s.v)} r={3} fill={s.who === "you" ? "#59e3a7" : "#ff7a66"} />
              </g>
            ) : (
              <circle key={i} cx={x(i)} cy={y(s.v)} r={3} fill="#f2b950" />
            ),
          )}
          <circle cx={x(k)} cy={y(mine)} r="5" className="bd-now" />
        </svg>
        <div className={`bd-event ${cur.who}`} key={k}>
          {tip ? tip.text : cur.text}
        </div>
      </div>
      <div className="bd-foot">
        <span className="bd-sell">SELL MY SEAT @ {mine.toFixed(4)}</span>
        <span className="muted small">hover a card to see what moved the price</span>
      </div>
    </div>
  );
}
