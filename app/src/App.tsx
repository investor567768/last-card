import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BN, utils } from "@coral-xyz/anchor";
import { Keypair, PublicKey } from "@solana/web3.js";
import { LcClient, TableState, lamports, sol, tablePda, handPda } from "./lib/lc";
import {
  ENDED,
  EVENT,
  HOUSE_FUND_SOL,
  PHASE,
  PLAYER_TOPUP_SOL,
  PROGRAM_ID,
  STAKE_SOL,
  explorerAddr,
  explorerTx,
  DEMO_HOUSE_SECRET,
} from "./lib/config";
import {
  NONE,
  SHAPE_LABEL,
  WHOT,
  canPlay,
  cardName,
  forcedPicks,
  handTotal,
  houseAccepts,
  houseMove,
  num,
  seatValue,
  SPECIAL_NAME,
} from "./lib/rules";
import { Card, CardBack, ShapeIcon } from "./components/Card";
import { StakeChart, Point } from "./components/StakeChart";
import { InjectedWallet, connectWallet, findWallets, payFromWallet, walletBrowseLinks } from "./lib/wallet";
import { DemoBoard } from "./components/DemoBoard";

function Ticker({ items, live }: { items: { id: number; text: string; tone?: "up" | "down" | "gold" }[]; live: boolean }) {
  const row = [...items, ...items];
  return (
    <div className={`ticker ${live ? "" : "example"}`} aria-label={live ? "Table events" : "Example table events"}>
      <span className={`ticker-tag ${live ? "on" : ""}`}>{live ? "LIVE" : "EXAMPLE"}</span>
      <div className="ticker-track">
        <div className="ticker-move" style={{ animationDuration: `${Math.max(18, items.length * 4)}s` }}>
          {row.map((it, i) => (
            <span key={`${it.id}-${i}`} className={`tick ${it.tone ?? ""}`}>
              {it.text}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

const bs58 = utils.bytes.bs58;
const BOT = 0; // in a game against the House, the House sits in seat 0
const COURIER_SOL = 0.035; // test SOL carried to a friend inside the invite link
const STAKES = [0.01, 0.05, 0.1, 0.25]; // what a player can put on a seat
const HOUSE_MAX_STAKE = 0.05; // the shared demo House matches stakes up to this

const loadKeypair = (name: string): Keypair => {
  const key = `lastcard-${name}`;
  try {
    const s = localStorage.getItem(key);
    if (s) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(s)));
  } catch {
    /* new one below */
  }
  const kp = Keypair.generate();
  try {
    localStorage.setItem(key, JSON.stringify(Array.from(kp.secretKey)));
  } catch {
    /* memory only */
  }
  return kp;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fmt = (s: number) => (s >= 0.1 ? s.toFixed(3) : s.toFixed(4));
const short = (s: string) => `${s.slice(0, 4)}…${s.slice(-4)}`;
const errText = (e: unknown) => {
  const m = e instanceof Error ? e.message : String(e);
  return m.length > 160 ? m.slice(0, 160) + "…" : m;
};

// An invite link: ?j=<table id>#<short code>. The code is hashed into a
// throwaway wallet holding the friend's test SOL.
const courierFrom = async (code: string) => {
  const seed = new Uint8Array(await crypto.subtle.digest("SHA-256", bs58.decode(code)));
  return Keypair.fromSeed(seed);
};
const readInvite = (): { id: BN; code: string | null } | null => {
  const q = new URLSearchParams(window.location.search);
  const j = q.get("j") || q.get("join");
  if (!j || !/^\d+$/.test(j)) return null;
  const code = window.location.hash.slice(1).replace(/^k=/, "") || null;
  return { id: new BN(j), code };
};

interface LogLine {
  id: number;
  text: string;
  sig?: string;
  er?: boolean;
}
interface Banner {
  id: number;
  title: string;
  sub?: string;
  tone: "good" | "bad" | "gold" | "plain";
}

const SETUP_STEPS = [
  "Open the table: both sides stake",
  "Send the table to MagicBlock's private rollup",
  "Seal the deck and both hands",
  "Shuffle with MagicBlock VRF and deal",
];

export default function App() {
  const house = useMemo(() => new LcClient(Keypair.fromSecretKey(DEMO_HOUSE_SECRET)), []);
  const me = useMemo(() => {
    // test mode only: ?mock&as=b gives a second player in the same browser
    const as = new URLSearchParams(window.location.search).get("as");
    return new LcClient(loadKeypair(as ? `me-${as}` : "me"));
  }, []);
  const invite = useMemo(readInvite, []);

  const [gameId, setGameId] = useState<BN | null>(() => {
    if (invite) return null;
    const s = localStorage.getItem("lastcard-game");
    return s ? new BN(s) : null;
  });
  const [table, setTable] = useState<TableState | null>(null);
  const [onEr, setOnEr] = useState(false);
  const [hand, setHand] = useState<number[]>([]);
  const [oppHand, setOppHand] = useState<number[] | null>(null);
  const [setupStep, setSetupStep] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<LogLine[]>([]);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [whotFor, setWhotFor] = useState<number | null>(null);
  const [offerShare, setOfferShare] = useState(0);
  const [funds, setFunds] = useState<{ house: number; me: number } | null>(null);
  const [payoutSig, setPayoutSig] = useState<string | null>(null);
  const [showRules, setShowRules] = useState(false);
  const [freshIdx, setFreshIdx] = useState<number[]>([]);
  const [history, setHistory] = useState<Point[]>([]);
  const [tape, setTape] = useState<{ id: number; text: string; tone?: "up" | "down" | "gold" }[]>([]);
  const [inviteLink, setInviteLink] = useState<string | null>(() => localStorage.getItem("lastcard-invite"));
  const [pendingInvite, setPendingInvite] = useState(invite);
  const [wallet, setWallet] = useState<{ w: InjectedWallet; pk: PublicKey } | null>(null);
  const [stake, setStake] = useState(STAKE_SOL);
  const [showWalletHelp, setShowWalletHelp] = useState(false);
  const [walletList, setWalletList] = useState<InjectedWallet[] | null>(null);
  const [walletErr, setWalletErr] = useState<Record<string, string>>({});
  const [inviteStake, setInviteStake] = useState<number | null>(null);
  const [theme, setTheme] = useState<string>(() => document.documentElement.dataset.theme || "light");
  const toggleTheme = () => {
    const next = theme === "light" ? "dark" : "light";
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("lastcard-theme", next);
    } catch {
      /* ignore */
    }
    setTheme(next);
  };

  // who is who at this table
  const vsHouse = !table || table.host.equals(house.pk);
  const mySeat = table ? Math.max(0, table.seats.findIndex((s) => s.equals(me.pk))) : 1;
  const oppSeat = 1 - mySeat;
  const oppName = vsHouse ? "The House" : "Your friend";
  const seatRef = useRef({ mySeat, oppSeat, oppName, vsHouse });
  seatRef.current = { mySeat, oppSeat, oppName, vsHouse };

  const logId = useRef(0);
  const addLog = useCallback((text: string, sig?: string, er?: boolean) => {
    setLog((l) => [{ id: ++logId.current, text, sig, er }, ...l].slice(0, 40));
  }, []);
  const bannerId = useRef(0);
  const showBanner = useCallback((title: string, sub: string | undefined, tone: Banner["tone"], ms = 1900) => {
    const id = ++bannerId.current;
    setBanner({ id, title, sub, tone });
    setTimeout(() => setBanner((b) => (b && b.id === id ? null : b)), ms);
  }, []);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>();
  const showToast = useCallback((t: string) => {
    setToast(t);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3400);
  }, []);

  // ------------------------------------------------------------ polling

  const lastEventKey = useRef("");
  const lastBalKey = useRef("");
  const prevHand = useRef<number[]>([]);
  const houseThinking = useRef(false);
  const finishing = useRef(false);
  const starting = useRef(false);
  const tableRef = useRef<TableState | null>(null);
  const gameIdRef = useRef<BN | null>(gameId);
  gameIdRef.current = gameId;

  const refreshFunds = useCallback(async () => {
    const [h, m] = await Promise.all([house.balance(), me.balance()]);
    setFunds({ house: h, me: m });
    return { house: h, me: m };
  }, [house, me]);

  useEffect(() => {
    refreshFunds();
  }, [refreshFunds]);

  // show the stake of the table you were invited to
  useEffect(() => {
    if (!pendingInvite) return;
    me.fetchTable(pendingInvite.id)
      .then((r) => r && setInviteStake(sol(r.table.stake)))
      .catch(() => undefined);
  }, [pendingInvite, me]);

  /** Open the wallet list: every Solana wallet in this browser, you pick one. */
  const connect = async () => {
    const all = findWallets();
    if (!all.length) {
      setShowWalletHelp(true);
      return;
    }
    setWalletErr({});
    setWalletList(all);
  };
  const connectOne = async (w: InjectedWallet) => {
    try {
      const pk = await connectWallet(w);
      setWallet({ w, pk });
      setWalletList(null);
      showToast(`${w.name} connected.`);
    } catch (e) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const code = (e as any)?.code;
      let msg = errText(e);
      if (code === -32603 || /unexpected/i.test(msg)) msg = "The wallet hit an error. Open it, make sure it has a Solana account and is unlocked, then try again.";
      else if (/reject|denied|cancel/i.test(msg)) msg = "Cancelled in the wallet.";
      setWalletErr((m) => ({ ...m, [w.name]: msg }));
      addLog(`Wallet ${w.name} failed: ${errText(e)}${code ? ` (code ${code})` : ""}`);
    }
  };
  const disconnect = async () => {
    try {
      await wallet?.w.provider.disconnect?.();
    } catch {
      /* ignore */
    }
    setWallet(null);
    setStake(STAKE_SOL);
  };

  /** Make sure this page's seat key holds `needSol`: from your wallet if connected,
   *  else (for the standard stake) from the demo House. */
  const fundSeat = useCallback(
    async (needSol: number, note: (t: string, sig?: string) => void) => {
      const have = await me.balance();
      if (have >= needSol) return;
      const short = needSol - have + 0.002;
      const walletSol = wallet ? (await me.base.getBalance(wallet.pk).catch(() => 0)) / 1e9 : 0;
      if (wallet && (walletSol >= short + 0.001 || needSol > STAKE_SOL + 0.035)) {
        if (walletSol < short + 0.001) throw new Error(`Your ${wallet.w.name} has ${fmt(walletSol)} devnet SOL. This stake needs ${fmt(short)}. Pick 0.01 to play on the House's test SOL.`);
        note(`Your ${wallet.w.name} funded your seat with ${fmt(short)} SOL`, await payFromWallet(wallet.w, wallet.pk, me.pk, short * 1e9, me.base));
        return;
      }
      if (needSol <= STAKE_SOL + 0.035) {
        note("The House topped up your seat with devnet SOL", await house.fund(me.pk, lamports(Math.max(short, PLAYER_TOPUP_SOL - have))));
        return;
      }
      throw new Error("Connect a wallet to stake more than 0.01 SOL.");
    },
    [me, house, wallet],
  );

  const withdraw = async () => {
    if (!wallet) return;
    setBusy(true);
    try {
      const raw = await me.base.getBalance(me.pk);
      if (raw <= 10_000) throw new Error("Nothing to send.");
      const sig = await me.fund(wallet.pk, new BN(raw - 5000));
      addLog(`Sent ${fmt((raw - 5000) / 1e9)} SOL to your ${wallet.w.name}`, sig);
      showToast("Sent to your wallet.");
      refreshFunds();
    } catch (e) {
      showToast(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const describeEvent = useCallback(
    (t: TableState) => {
      const { mySeat: mine, oppName: opp } = seatRef.current;
      const mineMove = t.lastSeat === mine;
      const who = mineMove ? "You" : opp;
      const slice = sol(t.slice);
      const WHO = mineMove ? "YOU" : opp === "The House" ? "HOUSE" : "FRIEND";
      const tick = (text: string, tone?: "up" | "down" | "gold") =>
        setTape((x) => [...x, { id: ++logId.current, text, tone }].slice(-14));
      if (t.lastKind === EVENT.DEALT) tick(`DEALT · ${t.shuffleSource === 1 ? "VRF SHUFFLE" : "BACKUP SHUFFLE"}`, "gold");
      if (t.lastKind === EVENT.PLAY) {
        const n = num(t.lastCard);
        const moved = slice * t.lastCount;
        if (forcedPicks(n) > 0 && t.lastCount)
          tick(`PRICE SHOCK · ${WHO} ▸ ${SPECIAL_NAME[n].toUpperCase()} ${mineMove ? "▲ +" : "▼ −"}${fmt(moved)} SOL`, mineMove ? "up" : "down");
        else tick(`${WHO} ▸ ${cardName(t.lastCard).toUpperCase()}${n === WHOT && t.called < 5 ? ` → ${SHAPE_LABEL[t.called].toUpperCase()}` : ""}`);
        if (t.counts[t.lastSeat] === 1 && t.phase === PHASE.PLAY) tick(`LAST CARD · ${WHO}`, "gold");
      }
      if (t.lastKind === EVENT.DRAW) tick(`${WHO} ▸ MARKET${t.lastCount ? " +1" : " EMPTY"}`);
      if (t.lastKind === EVENT.OFFER) tick(`${WHO} ▸ SELLS SEAT @ ${fmt(sol(t.offerAmount))}`, "gold");
      if (t.lastKind === EVENT.REJECT) tick(`${WHO} ▸ NO DEAL`);
      if (t.lastKind === EVENT.DEAL) tick(`${WHO} ▸ SEAT SOLD`, "gold");
      if (t.lastKind === EVENT.DEALT) {
        showBanner("Cards dealt", "Five each. Only you can see yours.", "gold", 1800);
        addLog(`Deck shuffled by ${t.shuffleSource === 1 ? "MagicBlock VRF" : "the backup source"} and dealt`, undefined, true);
        return;
      }
      if (t.lastKind === EVENT.PLAY) {
        const n = num(t.lastCard);
        addLog(`${who} played ${cardName(t.lastCard)}${t.called < 5 && n === WHOT ? `, asking for ${SHAPE_LABEL[t.called]}` : ""}`, undefined, true);
        const picks = forcedPicks(n);
        if (picks > 0) {
          const victim = mineMove ? `${opp} picks` : "You pick";
          const dir = mineMove ? "to you" : `to ${opp === "The House" ? "the House" : "your friend"}`;
          showBanner(
            `${SPECIAL_NAME[n]}!`,
            t.lastCount ? `${victim} ${t.lastCount} · ${fmt(slice * t.lastCount)} SOL moves ${dir}` : "The market is empty, nothing to pick",
            mineMove ? "good" : "bad",
            2300,
          );
        } else if (n === 1 || n === 8) {
          showBanner(`${SPECIAL_NAME[n]}!`, `${who} ${mineMove ? "play" : "plays"} again`, "plain", 1400);
        } else if (n === WHOT && t.called < 5) {
          showBanner("Whot!", `${who} ${mineMove ? "ask" : "asks"} for ${SHAPE_LABEL[t.called]}`, "gold", 1600);
        }
        if (t.counts[t.lastSeat] === 1 && t.phase === PHASE.PLAY) {
          setTimeout(
            () => showBanner("Last card!", mineMove ? "One more and the pot is yours" : `${opp} has one card left`, mineMove ? "gold" : "bad", 1800),
            2400,
          );
        }
        return;
      }
      if (t.lastKind === EVENT.DRAW) {
        addLog(`${who} went to market${t.lastCount ? "" : ": the market is empty"}`, undefined, true);
        if (!mineMove) showToast(`${opp} went to market`);
        return;
      }
      if (t.lastKind === EVENT.OFFER) {
        addLog(`${who} offered to sell ${mineMove ? "your" : "their"} seat for ${fmt(sol(t.offerAmount))} SOL`, undefined, true);
        if (!mineMove) showBanner("Seat for sale", `${opp} wants to sell their seat`, "gold", 1800);
        return;
      }
      if (t.lastKind === EVENT.REJECT) {
        addLog(`${who} declined the seat sale`, undefined, true);
        showBanner("No deal", mineMove ? "Play on" : `${opp} wants to play on`, "plain", 1600);
        return;
      }
      if (t.lastKind === EVENT.DEAL) addLog(`${who} bought the seat`, undefined, true);
    },
    [addLog, showBanner, showToast],
  );

  const poll = useCallback(async () => {
    if (!gameId) return;
    const r = await me.fetchTable(gameId).catch(() => null);
    if (!r || !gameIdRef.current || !gameIdRef.current.eq(gameId)) return;
    const t = r.table;
    tableRef.current = t;
    setTable(t);
    setOnEr(r.onEr);
    const seat = Math.max(0, t.seats.findIndex((s) => s.equals(me.pk)));
    const key = `${t.moves}-${t.lastKind}-${t.offerBy}`;
    if (key !== lastEventKey.current && t.phase >= PHASE.PLAY) {
      const first = lastEventKey.current === "";
      lastEventKey.current = key;
      if (!first) describeEvent(t);
    }
    // the stake chart: one point per change of your live stake
    if (t.phase >= PHASE.PLAY) {
      const potNow = sol(t.balances[0]) + sol(t.balances[1]);
      const v = t.phase >= PHASE.DONE ? sol(t.payouts[seat]) : seatValue(potNow, sol(t.balances[seat]), t.counts[seat], t.counts[1 - seat]);
      const bk = `${t.moves}-${v}-${t.phase >= PHASE.DONE}`;
      if (bk !== lastBalKey.current) {
        lastBalKey.current = bk;
        setHistory((h) => {
          if (h.length && h[h.length - 1].v === v) return h;
          let label: string | undefined;
          if (t.phase >= PHASE.DONE) label = t.endReason === ENDED.DEAL ? "cash-out" : "final";
          else if (t.lastKind === EVENT.PLAY && forcedPicks(num(t.lastCard)) > 0) label = SPECIAL_NAME[num(t.lastCard)];
          else if (t.lastKind === EVENT.DRAW && t.lastSeat === seat) label = "you went to market";
          else if (t.lastKind === EVENT.DRAW) label = "they went to market";
          else if (t.lastKind === EVENT.PLAY) label = t.lastSeat === seat ? "you played" : "they played";
          return [...(h.length ? h : [{ v: sol(t.stake) }]), { v, label }];
        });
      }
    }
    if (r.onEr && t.phase >= PHASE.PLAY) {
      const h = await me.readHand(gameId, seat);
      if (h) {
        const before = prevHand.current;
        if (before.length && h.length > before.length) setFreshIdx(h.map((_, i) => i).slice(before.length));
        prevHand.current = h;
        setHand(h);
      }
    }
  }, [gameId, me, describeEvent]);

  useEffect(() => {
    if (!gameId) return;
    poll();
    const iv = setInterval(poll, 1100);
    return () => clearInterval(iv);
  }, [gameId, poll]);

  useEffect(() => {
    if (!freshIdx.length) return;
    const tm = setTimeout(() => setFreshIdx([]), 1600);
    return () => clearTimeout(tm);
  }, [freshIdx]);

  // ------------------------------------------------------------ the House

  useEffect(() => {
    if (!gameId || !table || !onEr || !vsHouse || table.phase !== PHASE.PLAY || houseThinking.current) return;
    const answerOffer = table.offerBy === 1;
    const houseTurn = table.turn === BOT;
    if (!answerOffer && !houseTurn) return;
    houseThinking.current = true;
    (async () => {
      try {
        await sleep(answerOffer ? 1400 : 1000);
        const t = tableRef.current;
        if (!t || t.phase !== PHASE.PLAY) return;
        if (t.offerBy === 1) {
          const pot = sol(t.balances[0]) + sol(t.balances[1]);
          const yes = houseAccepts(pot - sol(t.offerAmount), pot, sol(t.balances[BOT]), t.counts[BOT], t.counts[1]);
          await house.respond(gameId, yes);
          return;
        }
        if (t.turn !== BOT) return;
        const h = await house.readHand(gameId, BOT);
        if (!h) return;
        const mv = houseMove(h, t.top, t.called, t.counts[1]);
        if (mv.kind === "play") await house.play(gameId, BOT, mv.index, mv.called);
        else await house.draw(gameId, BOT);
      } catch (e) {
        addLog(`The House's move failed: ${errText(e)}`);
      } finally {
        houseThinking.current = false;
        poll();
      }
    })();
  }, [gameId, table, onEr, vsHouse, house, addLog, poll]);

  // ------------------------------------------- friend game: start when seated

  useEffect(() => {
    if (!gameId || !table || vsHouse || mySeat !== 0 || starting.current) return;
    if ((table.phase !== PHASE.LOBBY && table.phase !== PHASE.SHUFFLING) || table.seats[1].equals(PublicKey.default)) return;
    starting.current = true;
    const id = gameId;
    const shuffling = table.phase === PHASE.SHUFFLING;
    (async () => {
      try {
        if (!shuffling) {
        showToast("Your friend joined. Dealing…");
        setSetupStep(1);
        if ((await me.balance()) < 0.012) await fundSeat(0.02, addLog);
        const del = await me.delegateAll(id);
        if (del[1]) addLog("Table, deck and hands sent to the private rollup", del[1]);
        setSetupStep(2);
        await me.sealAll(id);
        addLog("Deck sealed for everyone. Each hand sealed for its owner.", undefined, true);
        setSetupStep(3);
        await me.requestShuffle(id);
        addLog("Asked MagicBlock VRF for a shuffle", undefined, true);
        }
        setSetupStep(3);
        const end = Date.now() + (shuffling ? 8_000 : 25_000);
        let dealt = false;
        while (Date.now() < end) {
          const r = await me.fetchTable(id);
          if (r && r.table.phase >= PHASE.PLAY) {
            dealt = true;
            break;
          }
          await sleep(700);
        }
        if (!dealt) {
          addLog("VRF was slow, using the backup shuffle (marked on the table)", undefined, true);
          await me.shuffleBackup(id);
        }
      } catch (e) {
        addLog(`Dealing failed, retrying: ${errText(e)}`);
        await sleep(3000);
      } finally {
        setSetupStep(-1);
        starting.current = false;
        poll();
      }
    })();
  }, [gameId, table, vsHouse, mySeat, me, addLog, showToast, poll, fundSeat]);

  // ------------------------------------------------------- end of game

  const settleGame = useCallback(async () => {
    if (!gameId || finishing.current) return;
    const { vsHouse: vh, mySeat: mine } = seatRef.current;
    if (!vh && mine !== 0) return; // in a friend game, the table's opener pays out
    finishing.current = true;
    const runner = vh ? house : me;
    const id = gameId;
    const current = () => !!gameIdRef.current && gameIdRef.current.eq(id);
    const note = (text: string, sig?: string, er?: boolean) => current() && addLog(text, sig, er);
    try {
      const t0 = tableRef.current;
      if (t0 && t0.phase === PHASE.DONE && !(await runner.isOnBase(tablePda(id)))) {
        const sig = await runner.finish(id);
        note("Table, deck and both hands committed back to Solana", sig, true);
        await runner.waitOnBase(tablePda(id));
        await runner.waitOnBase(handPda(id, 0));
      }
      const r = await runner.fetchTable(id);
      if (r && !r.onEr && r.table.phase === PHASE.DONE) {
        const sig = await runner.settle(id, r.table);
        if (current()) setPayoutSig(sig);
        note("Paid out from the vault", sig);
      }
      await poll();
      refreshFunds();
    } catch (e) {
      if (!current()) {
        finishing.current = false;
        return;
      }
      note(`Pay-out step failed, retrying: ${errText(e)}`);
      setTimeout(() => {
        finishing.current = false;
        if (current()) settleGame();
      }, 4000);
      return;
    }
    finishing.current = false;
  }, [gameId, house, me, addLog, poll, refreshFunds]);

  useEffect(() => {
    if (!table || !gameId) return;
    if (table.phase === PHASE.DONE) {
      const t = table;
      const iWon = t.winner === mySeat;
      const tone = t.endReason === ENDED.DEAL ? "gold" : iWon ? "good" : t.winner === NONE ? "plain" : "bad";
      const title = t.endReason === ENDED.DEAL ? "Deal!" : iWon ? "Last card. You win!" : t.winner === NONE ? "A tie" : `${oppName} wins`;
      if (!finishing.current) showBanner(title, "Paying out from the vault…", tone, 2400);
      settleGame();
    }
    if (table.phase === PHASE.SETTLED && !oppHand) {
      Promise.all([me.readHandBase(gameId, oppSeat), me.readHandBase(gameId, mySeat)]).then(([o, m]) => {
        if (o) setOppHand(o);
        if (m) setHand(m);
      });
    }
  }, [table?.phase, gameId]); // eslint-disable-line react-hooks/exhaustive-deps

  // a friend game's opener keeps polling until paid; the guest sees SETTLED and reads hands
  useEffect(() => {
    if (table?.phase === PHASE.SETTLED && gameId) {
      me.readHandBase(gameId, oppSeat).then((o) => o && setOppHand(o));
    }
  }, [table?.phase, gameId, oppSeat, me]);

  // ------------------------------------------------- prepared House tables

  // A table against the House is prepared in the background (opened,
  // delegated, sealed) while you are not playing, so "Deal me in" only shuffles.
  const prepared = useRef<{ id: BN; done: Promise<BN> } | null>(null);
  const prepStep = useRef(0);
  const stepSink = useRef<((i: number) => void) | null>(null);
  const prepLogs = useRef<LogLine[]>([]);
  const [prepReady, setPrepReady] = useState(false);

  const prepareTable = useCallback((): Promise<BN> => {
    if (prepared.current) return prepared.current.done;
    // a table this browser prepared earlier and never played: reuse it
    const saved = localStorage.getItem("lastcard-prepared");
    if (saved) {
      const sid = new BN(saved);
      const reuse = (async () => {
        const r = await house.fetchTable(sid).catch(() => null);
        const t = r?.table;
        if (r?.onEr && t && t.phase === PHASE.LOBBY && t.sealed === 7 && t.seats[1].equals(me.pk)) {
          prepStep.current = 3;
          stepSink.current?.(3);
          setPrepReady(true);
          return sid;
        }
        localStorage.removeItem("lastcard-prepared");
        throw new Error("stale");
      })();
      const chained = reuse.catch(() => {
        prepared.current = null;
        return prepareTable();
      });
      prepared.current = { id: sid, done: chained };
      return chained;
    }
    const id = new BN(Math.floor(Math.random() * 2 ** 32));
    prepLogs.current = [];
    const note = (text: string, sig?: string, er?: boolean) => prepLogs.current.unshift({ id: ++logId.current, text, sig, er });
    const step = (i: number) => {
      prepStep.current = i;
      stepSink.current?.(i);
    };
    const done = (async () => {
      step(0);
      const f = await refreshFunds();
      if (f.house < STAKE_SOL + 0.05) throw new Error("The House wallet needs devnet SOL. See the box below.");
      if (f.me < PLAYER_TOPUP_SOL * 0.6) note("The House topped up your wallet with devnet SOL", await house.fund(me.pk, lamports(PLAYER_TOPUP_SOL - f.me)));
      note(`Table #${id.toString()} opened. You and the House each staked ${STAKE_SOL} SOL`, await house.createAndJoin(id, lamports(STAKE_SOL), me));
      step(1);
      const del = await house.delegateAll(id);
      note("Table, deck and hands sent to the private rollup", del[1]);
      step(2);
      await house.sealAll(id);
      note("Deck sealed for everyone. Each hand sealed for its owner.", undefined, true);
      step(3);
      localStorage.setItem("lastcard-prepared", id.toString());
      setPrepReady(true);
      return id;
    })();
    prepared.current = { id, done };
    done.catch(() => {
      if (prepared.current && prepared.current.id.eq(id)) prepared.current = null;
      setPrepReady(false);
    });
    return done;
  }, [house, me, refreshFunds]);

  // Only after a finished game against the House: visitors who just look around
  // should not lock the shared House's SOL in tables nobody plays.
  // Start preparing once the visitor shows intent (scrolls, taps or types), so
  // the table is usually ready by the time they press the button.
  const [intent, setIntent] = useState(false);
  useEffect(() => {
    if (intent) return;
    const go = () => setIntent(true);
    const evs = ["scroll", "pointerdown", "keydown", "touchstart"];
    evs.forEach((e) => window.addEventListener(e, go, { once: true, passive: true }));
    const t = setTimeout(go, 1200);
    return () => {
      clearTimeout(t);
      evs.forEach((e) => window.removeEventListener(e, go));
    };
  }, [intent]);
  const idle = (intent && !gameId && !table) || (table?.phase === PHASE.SETTLED && table.host.equals(house.pk));
  useEffect(() => {
    if (!idle || busy || pendingInvite || prepared.current || !funds || funds.house < STAKE_SOL + 0.1) return;
    prepareTable().catch(() => undefined);
  }, [idle, busy, funds, pendingInvite, prepareTable]);

  // ------------------------------------------------------------ actions

  const resetView = () => {
    setGameId(null);
    gameIdRef.current = null;
    tableRef.current = null;
    setTable(null);
    setHand([]);
    prevHand.current = [];
    setOppHand(null);
    setPayoutSig(null);
    setLog([]);
    setHistory([]);
    setTape([]);
    lastEventKey.current = "";
    lastBalKey.current = "";
    finishing.current = false;
    starting.current = false;
  };

  const playHouse = async () => {
    setBusy(true);
    resetView();
    setInviteLink(null);
    localStorage.removeItem("lastcard-invite");
    stepSink.current = setSetupStep;
    const custom = stake !== STAKE_SOL;
    setSetupStep(prepared.current && !custom ? prepStep.current : 0);
    try {
      let id: BN;
      if (custom) {
        // your own stake, funded from your wallet: a fresh table at that stake
        id = new BN(Math.floor(Math.random() * 2 ** 32));
        const f = await refreshFunds();
        if (f.house < stake + 0.03) throw new Error("The demo House can't match that stake right now. Try 0.01.");
        await fundSeat(stake + 0.01, addLog);
        addLog(`Table #${id.toString()} opened. You and the House each staked ${stake} SOL`, await house.createAndJoin(id, lamports(stake), me));
        setSetupStep(1);
        const del = await house.delegateAll(id);
        addLog("Table, deck and hands sent to the private rollup", del[1]);
        setSetupStep(2);
        await house.sealAll(id);
        addLog("Deck sealed for everyone. Each hand sealed for its owner.", undefined, true);
      } else {
        id = await prepareTable();
        prepared.current = null;
        localStorage.removeItem("lastcard-prepared");
        setPrepReady(false);
        setLog([...prepLogs.current]);
      }
      setSetupStep(3);
      await house.requestShuffle(id);
      addLog("Asked MagicBlock VRF for a shuffle", undefined, true);
      localStorage.setItem("lastcard-game", id.toString());
      const end = Date.now() + 25_000;
      let dealt = false;
      while (Date.now() < end) {
        const r = await house.fetchTable(id);
        if (r && r.table.phase >= PHASE.PLAY) {
          dealt = true;
          break;
        }
        await sleep(700);
      }
      if (!dealt) {
        addLog("VRF was slow, using the backup shuffle (marked on the table)", undefined, true);
        await house.shuffleBackup(id);
      }
      setGameId(id);
      refreshFunds();
    } catch (e) {
      prepared.current = null;
      showToast(errText(e));
      addLog(`Setup failed: ${errText(e)}`);
    } finally {
      stepSink.current = null;
      setSetupStep(-1);
      setBusy(false);
    }
  };

  /** Open a table for a friend: you take seat 0, and the link carries their test SOL. */
  const playFriend = async () => {
    setBusy(true);
    resetView();
    setSetupStep(0);
    try {
      const f = await refreshFunds();
      const standard = stake === STAKE_SOL;
      if (standard && f.house < STAKE_SOL + COURIER_SOL + 0.05) throw new Error("The demo House is being topped up. Try again in a few minutes, or connect a wallet.");
      await fundSeat(stake + 0.03, addLog); // stake + table rent + rollup hand-off fees
      const id = new BN(Math.floor(Math.random() * 2 ** 32));
      addLog(`Table #${id.toString()} opened, you staked ${stake} SOL`, await me.createTable(id, lamports(stake)));
      let code = "";
      if (standard) {
        // the link carries your friend's test SOL, so they need no wallet
        code = bs58.encode(crypto.getRandomValues(new Uint8Array(12)));
        const courier = await courierFrom(code);
        addLog("Test SOL for your friend put in the invite link", await house.fund(courier.publicKey, lamports(COURIER_SOL)));
      }
      const base = `${window.location.origin}${window.location.pathname}`.replace(/\/$/, "");
      const test = window.location.search.includes("mock") ? "&mock" : "";
      const link = `${base}?j=${id.toString()}${test}${code ? `#${code}` : ""}`;
      setInviteLink(link);
      localStorage.setItem("lastcard-invite", link);
      localStorage.setItem("lastcard-game", id.toString());
      setGameId(id);
    } catch (e) {
      showToast(errText(e));
      addLog(`Setup failed: ${errText(e)}`);
    } finally {
      setSetupStep(-1);
      setBusy(false);
    }
  };

  /** Join a friend's table from an invite link, with your own wallet. */
  const joinInvite = async () => {
    if (!pendingInvite) return;
    const { id, code } = pendingInvite;
    setBusy(true);
    resetView();
    try {
      const r = await me.fetchTable(id);
      if (!r) throw new Error("That table does not exist (yet). Ask your friend for a new link.");
      const t = r.table;
      const seated = t.seats[1].equals(me.pk);
      if (!seated) {
        if (!t.seats[1].equals(PublicKey.default)) throw new Error("Someone already took that seat.");
        const need = sol(t.stake) + 0.01;
        if ((await me.balance()) < need && wallet) {
          await fundSeat(need, addLog);
        } else if ((await me.balance()) < need) {
          if (!code) throw new Error(`This table's stake is ${fmt(sol(t.stake))} SOL each. Connect a wallet with devnet SOL to join.`);
          const c = new LcClient(await courierFrom(code));
          const raw = await c.base.getBalance(c.pk);
          if (raw / 1e9 < need) throw new Error("The test SOL in this link was already used.");
          // Move everything except the 5,000-lamport fee, so the invite wallet ends at exactly 0
          // (Solana refuses to leave a wallet with a tiny balance below its rent minimum).
          addLog("Test SOL from the invite moved to your own wallet", await c.fund(me.pk, new BN(raw - 5000)));
        }
        addLog(`You joined table #${id.toString()} and staked ${fmt(sol(t.stake))} SOL`, await me.join(id));
      }
      localStorage.setItem("lastcard-game", id.toString());
      window.history.replaceState(null, "", window.location.pathname);
      setPendingInvite(null);
      setGameId(id);
      showToast("You're in. Your friend's browser deals the cards.");
    } catch (e) {
      showToast(errText(e));
      addLog(`Join failed: ${errText(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const myTurn = !!table && table.phase === PHASE.PLAY && table.turn === mySeat && onEr;

  const playCard = async (i: number, called = NONE) => {
    if (!gameId || !table || !myTurn || busy) return;
    const c = hand[i];
    if (!canPlay(c, table.top, table.called)) {
      showToast(num(table.top) === WHOT ? `Play a ${SHAPE_LABEL[table.called]} or a Whot` : "Match the shape or the number");
      return;
    }
    if (num(c) === WHOT && called === NONE) {
      setWhotFor(i);
      return;
    }
    setBusy(true);
    try {
      await me.play(gameId, mySeat, i, called);
      await poll();
    } catch (e) {
      showToast(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const goToMarket = async () => {
    if (!gameId || !myTurn || busy) return;
    setBusy(true);
    try {
      await me.draw(gameId, mySeat);
      await poll();
    } catch (e) {
      showToast(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const sendOffer = async () => {
    if (!gameId || !table) return;
    setBusy(true);
    try {
      await me.offer(gameId, lamports(offerShare));
      showToast(`Seat offered. ${oppName} is pricing it…`);
      await poll();
    } catch (e) {
      showToast(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const answerOffer = async (accept: boolean) => {
    if (!gameId) return;
    setBusy(true);
    try {
      await me.respond(gameId, accept);
      await poll();
    } catch (e) {
      showToast(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const tryPeek = async () => {
    if (!gameId) return;
    const h = await me.readHand(gameId, oppSeat).catch(() => null);
    if (h) {
      showToast("The rollup showed the hand. Privacy is NOT working.");
      addLog(`Peek at ${oppName}'s hand: the rollup showed it (unexpected)`);
    } else {
      showBanner("Refused", "The private rollup only shows a hand to its owner", "plain", 2200);
      addLog(`You tried to read ${oppName === "The House" ? "the House's" : "your friend's"} hand: the private rollup refused`, undefined, true);
    }
  };

  const airdrop = async () => {
    setBusy(true);
    try {
      const { Connection, LAMPORTS_PER_SOL } = await import("@solana/web3.js");
      const c = new Connection("https://api.devnet.solana.com", "confirmed");
      const sig = await c.requestAirdrop(house.pk, LAMPORTS_PER_SOL);
      await c.confirmTransaction(sig, "confirmed");
      addLog("Free devnet SOL received from the Solana faucet", sig);
      await refreshFunds();
    } catch {
      showToast("The free faucet is busy right now. Use the Solana faucet link instead.");
    } finally {
      setBusy(false);
    }
  };

  const leaveTable = () => {
    localStorage.removeItem("lastcard-game");
    resetView();
  };

  const copyInvite = async () => {
    if (!inviteLink) return;
    try {
      await navigator.clipboard.writeText(inviteLink);
      showToast("Invite link copied. Send it to your friend.");
    } catch {
      showToast("Copy the link from the box.");
    }
  };

  // ------------------------------------------------------------ view

  const pot = table ? sol(table.balances[0]) + sol(table.balances[1]) : 0;
  const ended = !!table && table.phase >= PHASE.DONE;
  const myBal = table ? sol(ended ? table.payouts[mySeat] : table.balances[mySeat]) : 0;
  const oppBal = table ? sol(ended ? table.payouts[oppSeat] : table.balances[oppSeat]) : 0;
  const myShare = pot ? (myBal / pot) * 100 : 50;
  // the House buys your seat when it keeps at least 5% more than its own quote
  const buyLimitOf = (t: TableState | null) => {
    if (!t) return 0;
    const p = sol(t.balances[0]) + sol(t.balances[1]);
    const hq = seatValue(p, sol(t.balances[BOT]), t.counts[BOT], t.counts[1]);
    return Math.max(0, p - hq * 1.05);
  };
  const myQuote = table ? (ended ? myBal : seatValue(pot, myBal, table.counts[mySeat], table.counts[oppSeat])) : 0;
  const buyLimit = Math.floor(buyLimitOf(table) * 1e4) / 1e4;
  const oppQuote = table ? (ended ? oppBal : seatValue(pot, oppBal, table.counts[oppSeat], table.counts[mySeat])) : 0;
  const playing = !!table && table.phase === PHASE.PLAY;
  const over = ended;
  const settled = !!table && table.phase === PHASE.SETTLED;
  const lobby = !!table && table.phase < PHASE.PLAY;
  const lowHouse = funds !== null && funds.house < STAKE_SOL + 0.1 && !playing;
  const theirOffer = playing && table!.offerBy === oppSeat;

  useEffect(() => {
    if (table && table.phase === PHASE.PLAY && table.offerBy === NONE)
      setOfferShare(Number(Math.max(0, vsHouse ? Math.min(myQuote, buyLimit) : myQuote).toFixed(4)));
  }, [table?.offerBy, table?.phase, table?.moves]); // eslint-disable-line react-hooks/exhaustive-deps

  const tip = (() => {
    if (!table || !myTurn) return null;
    const pile =
      num(table.top) === WHOT && table.called < 5
        ? `a ${SHAPE_LABEL[table.called]} (the Whot asked for it)`
        : `a ${SHAPE_LABEL[table.top >> 5]} or a ${num(table.top)}`;
    const ok = hand.filter((c) => canPlay(c, table.top, table.called));
    if (!ok.length && table.deckLeft === 0)
      return `Tip: you need ${pile} and the market is empty. Going to market now ends the game: the lower hand total wins.`;
    if (!ok.length) return `Tip: you need ${pile}. You have none, so click Go to market to take a card.`;
    const hurt = ok.find((c) => [2, 5, 14].includes(num(c)));
    if (hurt) return `Tip: your ${cardName(hurt)} makes ${oppName === "The House" ? "the House" : "your friend"} pick cards, and moves SOL to you.`;
    if (hand.length === 2) return "Tip: play one more and you're on your last card.";
    return `Tip: you need ${pile}. Click a glowing card to play it.`;
  })();

  const status = (() => {
    if (pendingInvite)
      return inviteStake === null
        ? `Your friend invited you to table #${pendingInvite.id.toString()}.`
        : `Your friend invited you to a table. Stake: ${fmt(inviteStake)} test SOL each. Winner takes ${fmt(inviteStake * 2)}.`;
    if (setupStep >= 0) return SETUP_STEPS[setupStep] + "…";
    if (!table && gameId) return "Dealing your cards…";
    if (!table) return "Two hands. One pot. The first to play their last card takes it.";
    if (lobby && !vsHouse && table.seats[1].equals(PublicKey.default)) return "Waiting for your friend to open the invite link…";
    if (lobby) return "Dealing…";
    if (playing) {
      if (table.offerBy === mySeat) return `${oppName} is pricing your seat…`;
      if (theirOffer) return `${oppName} wants to sell their seat. Buy it or decline.`;
      return table.turn === mySeat ? "Your turn. Match the shape or the number, or go to market." : `${oppName} is playing…`;
    }
    if (table.phase === PHASE.DONE) return "Game over. Sending everything back to Solana…";
    return "Paid out. Both hands are now public on Solana.";
  })();

  const verdict = (() => {
    if (!table || !over) return null;
    const mine = sol(table.payouts[mySeat]);
    const st = sol(table.stake);
    const profit = mine - st;
    if (table.endReason === ENDED.DEAL)
      return { tone: "gold", title: `Seat sold. You left with ${fmt(mine)} SOL`, sub: `${profit >= 0 ? "+" : ""}${fmt(profit)} SOL on your ${fmt(st)} stake. ${oppName} took ${fmt(sol(table.payouts[oppSeat]))}.` };
    if (table.winner === mySeat)
      return { tone: "good", title: `You won ${fmt(mine)} SOL`, sub: `${table.endReason === ENDED.MARKET ? "The market ran out and your hand was lower." : "You played your last card first."} That's +${fmt(profit)} SOL on your stake.` };
    if (table.winner === oppSeat)
      return { tone: "bad", title: `${oppName} won the pot`, sub: `${table.endReason === ENDED.MARKET ? `The market ran out and ${oppName === "The House" ? "the House's" : "your friend's"} hand was lower.` : `${oppName} played ${oppName === "The House" ? "its" : "their"} last card first.`} You lost your ${fmt(st)} SOL stake.` };
    return { tone: "plain", title: "A tie", sub: "Equal hand totals. Each side kept its live stake." };
  })();

  const home = !table && !pendingInvite && setupStep < 0 && !gameId;
  // gentle scroll-in for the home sections
  useEffect(() => {
    if (!home) return;
    const els = Array.from(document.querySelectorAll(".reveal, .reveal-right, .feature, .steps > div"));
    const io = new IntersectionObserver(
      (entries) =>
        entries.forEach((e) => {
          if (e.isIntersecting) e.target.classList.add("in");
          // back below the screen: reset, so it plays again on the next scroll down
          else if (e.boundingClientRect.top >= window.innerHeight - 40) e.target.classList.remove("in");
        }),
      { threshold: 0.15 },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [home]);


  const stakePicker = (
    <div className="stakes" role="group" aria-label="Stake per seat">
      <span className="muted small">Stake</span>
      {STAKES.map((v) => (
        <button
          key={v}
          className={`stake ${stake === v ? "on" : ""}`}
          onClick={() => (v === STAKE_SOL || wallet ? setStake(v) : connect())}
          title={v === STAKE_SOL || wallet ? `${v} SOL per seat` : "Connect a wallet to stake more"}
        >
          {v}
        </button>
      ))}
      <span className="muted small">devnet test SOL per seat{!wallet && " · connect a wallet to stake more"}</span>
    </div>
  );
  const houseTooBig = stake > HOUSE_MAX_STAKE;
  const showStart = ((!table && !gameId) || over || (lobby && vsHouse && !busy)) && setupStep < 0 && !pendingInvite;

  return (
    <div className="app">
      <div className="backdrop" aria-hidden />
      <header className="top">
        <div
          className="brand"
          onClick={() => {
            localStorage.removeItem("lastcard-game");
            window.location.assign(window.location.pathname);
          }}
          role="button"
          title="Home"
        >
          <div className="logo">
            <ShapeIcon s={1} size={18} />
          </div>
          <div>
            <h1>Last Card</h1>
            <p>Hidden hands. Real stakes. On MagicBlock.</p>
          </div>
        </div>
        <div className="top-right">
          <nav className="nav">
            <a href="#how" onClick={(e) => { e.preventDefault(); if (!home) leaveTable(); setTimeout(() => document.getElementById("how")?.scrollIntoView({ behavior: "smooth" }), 50); }}>
              How it works
            </a>
            <a href="https://github.com/investor567768/last-card" target="_blank" rel="noreferrer">
              GitHub
            </a>
          </nav>
          {wallet ? (
            <button className="ghost wallet-btn" onClick={disconnect} title="Disconnect">
              <span className="dot-live" /> {wallet.pk.toBase58().slice(0, 4)}…{wallet.pk.toBase58().slice(-4)}
            </button>
          ) : (
            <button className="ghost wallet-btn" onClick={connect}>
              <span className="long">Connect wallet</span>
              <span className="short">Wallet</span>
            </button>
          )}
          <button
            className="ghost theme-btn"
            onClick={toggleTheme}
            aria-label={theme === "light" ? "Switch to dark mode" : "Switch to light mode"}
            title={theme === "light" ? "Dark mode" : "Light mode"}
          >
            {theme === "light" ? (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
              </svg>
            ) : (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <circle cx="12" cy="12" r="4.5" />
                <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
              </svg>
            )}
          </button>
          <button className="ghost" onClick={() => setShowRules((v) => !v)}>
            Rules
          </button>
        </div>
      </header>

      <Ticker
        items={
          tape.length
            ? tape
            : [
                { id: 1, text: "PRICE SHOCK · HOUSE ▸ PICK TWO ▼ −0.0100 SOL", tone: "down" as const },
                { id: 2, text: "YOU ▸ WHOT 20 → STAR" },
                { id: 3, text: "DEALT · VRF SHUFFLE", tone: "gold" as const },
                { id: 4, text: "YOU ▸ PICK THREE ▲ +0.0150 SOL", tone: "up" as const },
                { id: 5, text: "FRIEND ▸ SELLS SEAT @ 0.0420", tone: "gold" as const },
                { id: 6, text: "HOUSE ▸ MARKET +1" },
                { id: 7, text: "LAST CARD · YOU", tone: "gold" as const },
              ]
        }
        live={tape.length > 0}
      />

      {home && (
        <section className="home">
          <div className="home-hero">
            <div className="home-copy">
              <div className="eyebrow">
                <span className="dot-live" /> Live on Solana devnet · MagicBlock Private Ephemeral Rollup
              </div>
              <h2>
                Every hand is a position. <em>Trade it.</em>
              </h2>
              <p className="explain">Last Card is a card game for two players. You buy a seat, and that seat has a live price.</p>
              <p className="lede">
                Match the shape or number to play a card. Every move pushes your price up or down, and a Pick Two takes SOL from your rival. Sell
                your seat at any time, or finish your cards first and win the whole table.
              </p>
              <div className="home-cta">
                <button className="primary big" disabled={busy || houseTooBig} onClick={playHouse} title={houseTooBig ? "The House plays up to 0.05 SOL" : undefined}>
                  Play the House
                </button>
                <button className="secondary big" disabled={busy} onClick={playFriend}>
                  Challenge a friend
                </button>
                {prepReady && <span className="chip live">table ready</span>}
              </div>
              {stakePicker}
              <div className="fine">Free test SOL · no wallet needed at 0.01 · nothing to install</div>
            </div>
            <div className="home-art reveal-right">
              <DemoBoard />
            </div>
          </div>

          <div className="features reveal">
            <div className="feature">
              <div className="f-icon">
                <ShapeIcon s={3} size={18} />
              </div>
              <h3>Your cards stay secret</h3>
              <p>Each hand is sealed in MagicBlock's private rollup, and only its owner can read it. Try to see the other hand during a game: the rollup refuses.</p>
            </div>
            <div className="feature">
              <div className="f-icon">
                <ShapeIcon s={4} size={18} />
              </div>
              <h3>The shuffle is fair</h3>
              <p>MagicBlock VRF shuffles all 54 cards, and nobody can see the draw pile. After the game, both hands go public on Solana so you can check them.</p>
            </div>
            <div className="feature">
              <div className="f-icon">
                <ShapeIcon s={1} size={18} />
              </div>
              <h3>Cards move money</h3>
              <p>When you make your rival pick cards, some of their test SOL moves to you. Sell your seat while the price is good, or play on to win it all.</p>
            </div>
          </div>

          <div className="steps reveal" id="how">
            <div>
              <span className="n">1</span> Buy a seat with {STAKE_SOL} free test SOL
            </div>
            <div>
              <span className="n">2</span> Get five hidden cards
            </div>
            <div>
              <span className="n">3</span> Play cards to raise your price
            </div>
            <div>
              <span className="n">4</span> Sell your seat, or finish first and win it all
            </div>
          </div>
        </section>
      )}

      {showRules && (
        <section className="panel rules">
          <ol>
            <li>Both sides stake {STAKE_SOL} SOL. Five cards each, shuffled by MagicBlock VRF.</li>
            <li>Play a card that matches the top card's shape or number. No match? Go to market and pick one.</li>
            <li>
              Specials: <b>1</b> Hold On (play again) · <b>2</b> Pick Two · <b>5</b> Pick Three · <b>8</b> Suspension · <b>14</b> General Market (they pick 1) · <b>20</b> Whot (play on anything, ask for a shape).
            </li>
            <li>Every card your opponent is forced to pick moves {fmt(STAKE_SOL / 10)} SOL of their stake to you.</li>
            <li>Your seat has a live price. Sell it at any time: if the other side buys, the vault pays the split right away.</li>
            <li>First to play their last card takes the whole table. If the market runs out, the lower hand total wins.</li>
          </ol>
        </section>
      )}

      {!home && (
      <section className="statusbar">
        <span>{status}</span>
        {prepReady && (!table || over) && setupStep < 0 && !pendingInvite && <span className="chip live">table ready</span>}
        {table && table.shuffleSource > 0 && <span className="chip">{table.shuffleSource === 1 ? "Shuffled by VRF" : "Backup shuffle"}</span>}
        {pendingInvite && inviteStake !== null && inviteStake > STAKE_SOL && !wallet && (
          <button className="secondary" disabled={busy} onClick={connect}>
            Connect wallet to stake
          </button>
        )}
        {pendingInvite && (
          <button className="primary" disabled={busy || (inviteStake !== null && inviteStake > STAKE_SOL && !wallet)} onClick={joinInvite}>
            {busy ? "Joining…" : inviteStake !== null ? `Stake ${fmt(inviteStake)} SOL and join` : "Join the table"}
          </button>
        )}
        {showStart && (
          <>
            {table && stakePicker}
            <button className="secondary" disabled={busy} onClick={playFriend}>
              Challenge a friend
            </button>
            <button className="primary" disabled={busy || houseTooBig} onClick={playHouse}>
              {table ? "Play the House again" : "Play the House"}
            </button>
          </>
        )}
        {playing && vsHouse && (
          <button className="ghost" onClick={leaveTable} title="Stop this game and go back to the home page">
            Leave
          </button>
        )}
      </section>
      )}

      {inviteLink && !vsHouse && table && table.phase === PHASE.LOBBY && mySeat === 0 && (
        <section className="panel invite">
          <div>
            Send this link to your friend.{" "}
            {inviteLink.includes("#")
              ? `It carries ${COURIER_SOL} test SOL for their stake, so they need no wallet.`
              : `Your stake is ${fmt(sol(table.stake))} SOL, so they need to connect a wallet with devnet SOL.`}{" "}
            The game starts when they join.
          </div>
          <code>{inviteLink}</code>
          <button className="secondary" onClick={copyInvite}>
            Copy invite link
          </button>
        </section>
      )}

      {setupStep >= 0 && (
        <section className="panel setup">
          {SETUP_STEPS.map((s, i) => (
            <div key={s} className={`step ${i < setupStep ? "done" : i === setupStep ? "now" : ""}`}>
              <span className="dot" />
              {s}
            </div>
          ))}
        </section>
      )}

      {table && table.phase >= PHASE.PLAY && (
        <main className="table">
          <section className="market">
            <div className="quotes">
              <div className="q">
                <span className="q-label">YOUR SEAT</span>
                <span className="q-price">{myQuote.toFixed(4)}</span>
                <span className={`tick ${myQuote >= sol(table.stake) ? "up" : "down"}`}>
                  {myQuote >= sol(table.stake) ? "▲" : "▼"} {Math.abs(((myQuote - sol(table.stake)) / sol(table.stake)) * 100).toFixed(1)}%
                </span>
              </div>
              <div className="q">
                <span className="q-label">{oppName === "The House" ? "HOUSE SEAT" : "FRIEND'S SEAT"}</span>
                <span className="q-price dim">{oppQuote.toFixed(4)}</span>
                <span className={`tick ${oppQuote >= sol(table.stake) ? "up" : "down"}`}>
                  {oppQuote >= sol(table.stake) ? "▲" : "▼"} {Math.abs(((oppQuote - sol(table.stake)) / sol(table.stake)) * 100).toFixed(1)}%
                </span>
              </div>
              <div className="q">
                <span className="q-label">TABLE VALUE</span>
                <span className="q-price dim">{fmt(pot)}</span>
                <span className="tick">SOL</span>
              </div>
              <div className="q">
                <span className="q-label">CARDS LEFT</span>
                <span className="q-price dim">
                  {table.counts[mySeat]} · {table.counts[oppSeat]}
                </span>
                <span className="tick">you · them</span>
              </div>
            </div>
            <div className="money">
              <StakeChart points={history} start={sol(table.stake)} pot={pot} oppQuote={oppQuote} oppLabel={oppName === "The House" ? "House" : "Friend"} />
              <p className="price-note">
                Seat price = half the SOL you hold + half the table × your chance of going out first (fewer cards, better chance). Pick Two, Pick
                Three and General Market make the other player pick cards, and each card they pick moves {fmt(sol(table.slice))} SOL from them to you.
              </p>
              <div className="pot">
                <div className="meter">
                  <div className="me" style={{ width: `${myShare}%` }} />
                </div>
                <div className="pot-foot">
                  <span>You hold {fmt(myBal)}</span>
                  <span>{over ? "final split" : `price shock: ${fmt(sol(table.slice))} per card picked`}</span>
                  <span>
                    {oppName === "The House" ? "House" : "Friend"} holds {fmt(oppBal)}
                  </span>
                </div>
              </div>
            </div>

            {settled && gameId && (
              <div className="verify">
                <div className="verify-title">Verify this game on Solana</div>
                <div className="verify-grid">
                  <a href={explorerAddr(PROGRAM_ID.toBase58())} target="_blank" rel="noreferrer">Program ↗</a>
                  <a href={explorerAddr(tablePda(gameId).toBase58())} target="_blank" rel="noreferrer">Table account ↗</a>
                  <a href={explorerAddr(handPda(gameId, 0).toBase58())} target="_blank" rel="noreferrer">Hand, seat 1 ↗</a>
                  <a href={explorerAddr(handPda(gameId, 1).toBase58())} target="_blank" rel="noreferrer">Hand, seat 2 ↗</a>
                  {payoutSig && <a href={explorerTx(payoutSig)} target="_blank" rel="noreferrer">Payout transaction ↗</a>}
                  <span>Shuffle: {table.shuffleSource === 1 ? "MagicBlock VRF" : "backup (rollup clock)"}</span>
                </div>
                <div className="muted small">Both hands were private during play. They were committed back to Solana when the game ended, so anyone can now read them and check the result.</div>
              </div>
            )}
            {verdict && (
              <div className={`verdict ${verdict.tone}`}>
                <h2>{verdict.title}</h2>
                <p>{verdict.sub}</p>
                {settled && wallet && (
                  <button className="primary withdraw" disabled={busy} onClick={withdraw}>
                    Send my SOL to my {wallet.w.name}
                  </button>
                )}
                <p className="muted small">
                  {settled ? "Paid out automatically from the vault." : "Paying out…"}
                  {payoutSig && (
                    <>
                      {" "}
                      <a href={explorerTx(payoutSig)} target="_blank" rel="noreferrer">
                        See the payout ↗
                      </a>
                    </>
                  )}
                </p>
              </div>
            )}
            {theirOffer && (
              <div className="incoming">
                <span>
                  {oppName} wants to sell their seat: they leave with <b>{fmt(sol(table.offerAmount))}</b>, you take the table and <b>{fmt(pot - sol(table.offerAmount))}</b> SOL.
                </span>
                <button className="primary" disabled={busy} onClick={() => answerOffer(true)}>
                  Buy their seat
                </button>
                <button className="secondary" disabled={busy} onClick={() => answerOffer(false)}>
                  Decline
                </button>
              </div>
            )}
            {playing && (
              <div className="sell">
                <span className="muted small">Sell your seat for</span>
                <input
                  type="range"
                  min={0}
                  max={pot}
                  step={0.001}
                  value={offerShare}
                  onChange={(e) => setOfferShare(Number(e.target.value))}
                  disabled={table.offerBy !== NONE}
                />
                <span className="mono">{fmt(offerShare)} SOL</span>
                <button className="secondary" disabled={busy || table.offerBy !== NONE} onClick={sendOffer}>
                  {table.offerBy === mySeat ? "Waiting…" : "Sell"}
                </button>
                <span className="muted small">
                  your quote is {fmt(myQuote)}
                  {vsHouse && ` · the House buys at ${fmt(buyLimit)} or less`}
                </span>
              </div>
            )}
          </section>

          <div className="seat opp">
            <div className="seat-head">
              <span className="who">{oppName}</span>
              <span className="mono">{fmt(oppBal)} SOL</span>
              <span className="muted">{table.counts[oppSeat]} cards</span>
              {playing && table.turn === oppSeat && <span className="chip live">playing</span>}
            </div>
            <div className="fan">
              {oppHand && over
                ? oppHand.map((c, i) => <Card key={i} c={c} small />)
                : Array.from({ length: table.counts[oppSeat] }, (_, i) => <CardBack key={i} small />)}
            </div>
            {playing && (
              <button className="link" onClick={tryPeek}>
                Try to see {oppName === "The House" ? "the House's" : "your friend's"} hand
              </button>
            )}
            {over && oppHand && (
              <div className="muted small">
                {oppHand.length === 0
                  ? `${oppName} played all ${oppName === "The House" ? "its" : "their"} cards.`
                  : `${oppName === "The House" ? "The House's" : "Your friend's"} hand, revealed from Solana after the game. Total ${handTotal(oppHand)}.`}
              </div>
            )}
          </div>

          <div className="middle">
            <div className="pile">
              <div className="market">
                <CardBack label={String(table.deckLeft)} />
                <span className="muted small">market</span>
              </div>
              <div className="top-card" key={`${table.moves}-${table.top}`}>
                {table.top !== NONE && <Card c={table.top} />}
                {table.top !== NONE && num(table.top) === WHOT && table.called < 5 ? (
                  <span className="asks small">
                    asks for <ShapeIcon s={table.called} size={13} /> {SHAPE_LABEL[table.called]}
                  </span>
                ) : (
                  <span className="muted small">on the pile</span>
                )}
              </div>
            </div>

          </div>

          <div className="seat you">
            <div className="seat-head">
              <span className="who">You</span>
              <span className="mono">{fmt(myBal)} SOL</span>
              <span className="muted">{hand.length} cards</span>
              {myTurn && <span className="chip live gold">your turn</span>}
            </div>
            <div className="fan hand">
              {hand.map((c, i) => (
                <Card
                  key={`${i}-${c}`}
                  c={c}
                  playable={myTurn && canPlay(c, table.top, table.called)}
                  dim={myTurn && !canPlay(c, table.top, table.called)}
                  fresh={freshIdx.includes(i)}
                  onClick={myTurn && !busy ? () => playCard(i) : undefined}
                />
              ))}
            </div>
            {busy && playing && <div className="sending">Sending your move to the rollup…</div>}
            {myTurn && !busy && tip && <div className="tip">{tip}</div>}
            {playing && (
              <div className="actions">
                <button className="secondary" disabled={!myTurn || busy} onClick={goToMarket}>
                  Go to market
                </button>
              </div>
            )}
          </div>
        </main>
      )}

      {whotFor !== null && (
        <div className="modal" onClick={() => setWhotFor(null)}>
          <div className="panel pick" onClick={(e) => e.stopPropagation()}>
            <h3>Whot! Ask for a shape</h3>
            <div className="shapes">
              {[0, 1, 2, 3, 4].map((s) => (
                <button
                  key={s}
                  onClick={() => {
                    const i = whotFor;
                    setWhotFor(null);
                    playCard(i, s);
                  }}
                >
                  <ShapeIcon s={s} size={34} />
                  <span>{SHAPE_LABEL[s]}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {walletList && (
        <div className="modal" onClick={() => setWalletList(null)}>
          <div className="panel pick wallet-list" onClick={(e) => e.stopPropagation()}>
            <h3>Choose a wallet</h3>
            {walletList.map((w) => (
              <div key={w.name} className="wallet-row">
                <button className="ghost" onClick={() => connectOne(w)}>
                  {w.icon ? <img src={w.icon} alt="" width={20} height={20} /> : <span className="wdot" />}
                  <span>{w.name}</span>
                </button>
                {walletErr[w.name] && <p className="small warn">{walletErr[w.name]}</p>}
              </div>
            ))}
            <p className="muted small">Stakes are devnet test SOL. A wallet with no devnet SOL can still play at 0.01: the House covers it.</p>
          </div>
        </div>
      )}

      {showWalletHelp && (
        <div className="modal" onClick={() => setShowWalletHelp(false)}>
          <div className="panel pick" onClick={(e) => e.stopPropagation()}>
            <h3>Connect a wallet</h3>
            <p className="small">
              No wallet found in this browser. On a computer, install Phantom or Solflare and refresh. On a phone, open Last Card inside your wallet's
              browser:
            </p>
            <div className="fund-actions">
              <a className="btn-link" href={walletBrowseLinks().phantom}>Open in Phantom ↗</a>
              <a className="btn-link" href={walletBrowseLinks().solflare}>Open in Solflare ↗</a>
            </div>
            <p className="muted small">Set the wallet to devnet (in Phantom: Settings → Developer settings → Testnet mode). Stakes here are devnet test SOL.</p>
          </div>
        </div>
      )}

      {lowHouse && !pendingInvite && (!table || vsHouse) && (
        <section className="panel fund">
          <div>
            The demo House is being topped up with devnet test SOL ({funds ? fmt(funds.house) : 0} left). Please try again in a few minutes. You can also help by sending it free test SOL from the faucet below.
          </div>
          <code>{`solana transfer ${house.pk.toBase58()} ${HOUSE_FUND_SOL} --allow-unfunded-recipient`}</code>
          <div className="fund-actions">
            <button className="primary" disabled={busy} onClick={airdrop}>
              Get free test SOL
            </button>
            <a href="https://faucet.solana.com" target="_blank" rel="noreferrer" onClick={() => navigator.clipboard?.writeText(house.pk.toBase58())}>
              Or use the Solana faucet (address copied) ↗
            </a>
            <button className="ghost" onClick={refreshFunds}>
              Check again
            </button>
          </div>
        </section>
      )}

      {!home && (
      <section className="panel activity">
        <h3>On-chain activity</h3>
        {log.length === 0 && <div className="muted small">Nothing yet.</div>}
        {log.slice(0, 14).map((l) => (
          <div key={l.id} className="logline">
            <span>{l.text}</span>
            {l.sig ? (
              <a className="mono" href={explorerTx(l.sig)} target="_blank" rel="noreferrer">
                {short(l.sig)} ↗
              </a>
            ) : l.er ? (
              <span className="mono muted">private rollup</span>
            ) : null}
          </div>
        ))}
      </section>
      )}

      <footer className="foot small">
        <div className="foot-links">
          <a href="https://github.com/investor567768/last-card" target="_blank" rel="noreferrer">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
              <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z" />
            </svg>
            Code
          </a>
          <a href={explorerAddr(PROGRAM_ID.toBase58())} target="_blank" rel="noreferrer">
            Program on Solana
          </a>
        </div>
        <div className="muted">Built with MagicBlock on Solana devnet{gameId && <> · table #{gameId.toString()}</>}</div>
      </footer>

      {banner && (
        <div className={`flash ${banner.tone}`} key={banner.id}>
          <div className="flash-title">{banner.title}</div>
          {banner.sub && <div className="flash-sub">{banner.sub}</div>}
        </div>
      )}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
