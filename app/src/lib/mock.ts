// Test harness: ?mock in the URL replaces chain calls with in-memory tables
// that follow the same rules as the program, so the screens can be checked
// without devnet. Privacy is mimicked: a hand is only readable by its seat.
import { BN } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { LcClient, TableState } from "./lc";
import { canPlay, forcedPicks, fullDeck, handTotal, NONE, num, playsAgain, WHOT } from "./rules";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
interface Sim { t: TableState; deck: number[]; hands: number[][]; onBase: boolean }
let sims = new Map<string, Sim>();
// Shared across tabs through localStorage, so two pages can play each other.
const KEY = "lastcard-mock-sims";
const enc = (v: unknown): unknown =>
  v instanceof BN ? { $bn: v.toString() } : v instanceof PublicKey ? { $pk: v.toBase58() } :
  Array.isArray(v) ? v.map(enc) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) : v;
const dec = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(dec);
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if ("$bn" in o) return new BN(o.$bn as string);
    if ("$pk" in o) return new PublicKey(o.$pk as string);
    return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, dec(x)]));
  }
  return v;
};
const load = () => {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) sims = new Map(Object.entries(dec(JSON.parse(raw)) as Record<string, Sim>));
  } catch { /* keep memory */ }
};
const save = () => localStorage.setItem(KEY, JSON.stringify(enc(Object.fromEntries(sims))));
const S = (id: BN) => { load(); return sims.get(id.toString())!; };
const wrapAll = () => {
  for (const name of Object.getOwnPropertyNames(P)) {
    const d = Object.getOwnPropertyDescriptor(P, name);
    if (!d || typeof d.value !== "function") continue;
    const f = d.value;
    if (typeof f !== "function" || name === "constructor") continue;
    P[name] = async function (this: unknown, ...args: unknown[]) {
      load();
      const r = await (f as (...a: unknown[]) => unknown).apply(this, args);
      if (!/^(fetch|read|is|wait|balance)/.test(name)) save();
      return r;
    };
  }
};
const P = LcClient.prototype as unknown as Record<string, unknown>;
const forceMarketEnd = location.search.includes("market");
const slow = location.search.includes("slow") ? 1500 : 200;

const pot = (t: TableState) => t.balances[0].add(t.balances[1]);
const sync = (s: Sim) => {
  s.t.counts = [s.hands[0].length, s.hands[1].length];
  s.t.deckLeft = s.deck.length;
};
const endWin = (t: TableState, w: number, reason: number) => {
  t.payouts = [new BN(0), new BN(0)];
  t.payouts[w] = pot(t);
  t.winner = w;
  t.endReason = reason;
  t.phase = 3;
};
const moveStake = (t: TableState, from: number, to: number, cards: number) => {
  const amt = BN.min(t.slice.muln(cards), t.balances[from]);
  t.balances[from] = t.balances[from].sub(amt);
  t.balances[to] = t.balances[to].add(amt);
};

P.balance = async () => 1;
P.fund = async () => "mockfund";
const create = (host: PublicKey, id: BN, stake: BN) => {
  const t: TableState = {
    gameId: id, host, seats: [host, PublicKey.default], stake, slice: stake.divn(10),
    phase: 0, turn: 1, top: NONE, called: NONE, counts: [0, 0], deckLeft: 0,
    balances: [stake, new BN(0)], payouts: [new BN(0), new BN(0)], offerBy: NONE, offerAmount: new BN(0),
    winner: NONE, endReason: 0, shuffleSource: 0, sealed: 0, moves: 0, lastSeat: NONE, lastKind: 0, lastCard: NONE, lastCount: 0,
  };
  sims.set(id.toString(), { t, deck: [], hands: [[], []], onBase: true });
  save();
};
P.createTable = async function (this: LcClient, id: BN, stake: BN) {
  await sleep(slow);
  load();
  create(this.pk, id, stake);
  return "mockcreate";
};
P.join = async function (this: LcClient, id: BN) {
  const t = S(id).t;
  t.seats[1] = this.pk;
  t.balances[1] = t.stake;
  return "mockjoin";
};
P.createAndJoin = async function (this: LcClient, id: BN, stake: BN, guest: LcClient) {
  await sleep(slow);
  load();
  create(this.pk, id, stake);
  const t = S(id).t;
  t.seats[1] = guest.pk;
  t.balances[1] = stake;
  return "mockcreatejoin";
};
P.delegateAll = async (id: BN) => { await sleep(slow); load(); S(id).onBase = false; return ["mockdel1", "mockdel2"]; };
P.sealAll = async (id: BN) => { await sleep(slow); load(); S(id).t.sealed = 7; return ["mockseal1", "mockseal2"]; };
P.requestShuffle = async (id: BN) => {
  const s = S(id);
  s.t.phase = 1;
  setTimeout(() => {
    load();
    const s = sims.get(id.toString())!;
    const d = fullDeck().sort(() => Math.random() - 0.5);
    s.hands = [d.slice(0, 5), d.slice(5, 10)];
    let k = 10;
    while ([1, 2, 5, 8, 14, 20].includes(num(d[k]))) k++;
    [d[10], d[k]] = [d[k], d[10]];
    s.t.top = d[10];
    s.deck = d.slice(11);
    if (forceMarketEnd) s.deck = s.deck.slice(0, 2);
    Object.assign(s.t, { called: NONE, turn: 1, shuffleSource: 1, lastKind: 6, phase: 2 });
    sync(s);
    save();
  }, 900);
  return "mockvrf";
};
P.shuffleBackup = async () => "mockbackup";
P.play = async function (this: LcClient, id: BN, seat: number, index: number, called: number) {
  await sleep(150);
  const s = S(id), t = s.t;
  if (t.phase !== 2 || t.turn !== seat || !t.seats[seat].equals(this.pk)) throw new Error("Not your turn");
  const c = s.hands[seat][index];
  if (c === undefined || !canPlay(c, t.top, t.called)) throw new Error("That card does not match the pile");
  s.hands[seat].splice(index, 1);
  const n = num(c);
  t.called = n === WHOT ? called : NONE;
  t.top = c;
  const other = 1 - seat;
  let picked = 0;
  for (let i = 0; i < forcedPicks(n); i++) if (s.deck.length) { s.hands[other].push(s.deck.shift()!); picked++; }
  moveStake(t, other, seat, picked);
  Object.assign(t, { lastSeat: seat, lastKind: 1, lastCard: c, lastCount: picked, moves: t.moves + 1 });
  sync(s);
  if (!s.hands[seat].length) endWin(t, seat, 1);
  else if (!playsAgain(n)) t.turn = other;
  return "mockplay" + t.moves;
};
P.draw = async function (this: LcClient, id: BN, seat: number) {
  await sleep(150);
  const s = S(id), t = s.t;
  if (t.phase !== 2 || t.turn !== seat) throw new Error("Not your turn");
  const other = 1 - seat;
  Object.assign(t, { lastSeat: seat, lastKind: 2, lastCard: NONE, moves: t.moves + 1 });
  if (s.deck.length) {
    s.hands[seat].push(s.deck.shift()!);
    t.lastCount = 1;
    t.turn = other;
    sync(s);
  } else {
    t.lastCount = 0;
    sync(s);
    const a = handTotal(s.hands[seat]), b = handTotal(s.hands[other]);
    if (a < b) endWin(t, seat, 2);
    else if (b < a) endWin(t, other, 2);
    else { t.payouts = [...t.balances]; t.winner = NONE; t.endReason = 2; t.phase = 3; }
  }
  return "mockdraw" + t.moves;
};
P.offer = async function (this: LcClient, id: BN, amount: BN) {
  const t = S(id).t;
  const me = t.seats.findIndex((x) => x.equals(this.pk));
  Object.assign(t, { offerBy: me, offerAmount: amount, lastSeat: me, lastKind: 3, lastCard: NONE, lastCount: 0 });
  return "mockoffer";
};
P.respond = async function (this: LcClient, id: BN, accept: boolean) {
  const t = S(id).t;
  const me = t.seats.findIndex((x) => x.equals(this.pk));
  const by = t.offerBy;
  if (accept) {
    const total = pot(t);
    t.payouts = [new BN(0), new BN(0)];
    t.payouts[by] = t.offerAmount;
    t.payouts[me] = total.sub(t.offerAmount);
    Object.assign(t, { winner: NONE, endReason: 3, phase: 3, lastKind: 5, lastSeat: me });
  } else {
    Object.assign(t, { offerBy: NONE, offerAmount: new BN(0), lastKind: 4, lastSeat: me });
  }
  return "mockrespond";
};
P.finish = async (id: BN) => { setTimeout(() => { S(id).onBase = true; save(); }, 600); return "mockfinish"; };
P.isOnBase = async function (this: LcClient, p: PublicKey) {
  load();
  for (const [k, s] of sims) {
    const id = new BN(k);
    const { tablePda, handPda } = await import("./lc");
    if (tablePda(id).equals(p) || handPda(id, 0).equals(p) || handPda(id, 1).equals(p)) return s.onBase;
  }
  return true;
};
P.waitOnBase = async function (this: LcClient, p: PublicKey) {
  while (!(await (P.isOnBase as (p: PublicKey) => Promise<boolean>).call(this, p))) await sleep(200);
};
P.waitOnEr = async () => undefined;
P.settle = async (id: BN) => { S(id).t.phase = 4; return "mocksettle"; };
P.fetchTable = async (id: BN) => {
  load();
  const s = sims.get(id.toString());
  if (!s) return null;
  const t = s.t;
  return { table: { ...t, seats: [...t.seats], counts: [...t.counts], balances: [...t.balances], payouts: [...t.payouts] }, onEr: !s.onBase };
};
P.readHand = async function (this: LcClient, id: BN, seat: number) {
  load();
  const s = sims.get(id.toString());
  if (!s || !s.t.seats[seat].equals(this.pk)) return null; // the rollup refuses other seats
  return [...s.hands[seat]];
};
P.readHandBase = async (id: BN, seat: number) => {
  const s = sims.get(id.toString());
  return s && s.onBase ? [...s.hands[seat]] : null;
};

wrapAll();
