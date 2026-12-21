// The card rules, mirrored from the on-chain program (programs/lastcard/src/lib.rs).
// The program is the referee; this copy only lights up playable cards and runs the House.

export const NONE = 255;
export const WHOT = 20;
export const SHAPES = ["circle", "triangle", "cross", "square", "star", "whot"] as const;
export const SHAPE_LABEL = ["Circle", "Triangle", "Cross", "Square", "Star", "Whot"];

export const card = (s: number, n: number) => (s << 5) | n;
export const shape = (c: number) => c >> 5;
export const num = (c: number) => c & 31;

export const SPECIAL_NAME: Record<number, string> = {
  1: "Hold On",
  2: "Pick Two",
  5: "Pick Three",
  8: "Suspension",
  14: "General Market",
  20: "Whot",
};
export const isSpecial = (n: number) => n in SPECIAL_NAME;
export const forcedPicks = (n: number) => (n === 2 ? 2 : n === 5 ? 3 : n === 14 ? 1 : 0);
export const playsAgain = (n: number) => [1, 2, 5, 8, 14].includes(n);

export function canPlay(c: number, top: number, called: number) {
  if (num(c) === WHOT) return true;
  if (num(top) === WHOT) return shape(c) === called;
  return shape(c) === shape(top) || num(c) === num(top);
}

export function fullDeck(): number[] {
  const round = [1, 2, 3, 4, 5, 7, 8, 10, 11, 12, 13, 14];
  const cross = [1, 2, 3, 5, 7, 10, 11, 13, 14];
  const star = [1, 2, 3, 4, 5, 7, 8];
  const d: number[] = [];
  [round, round, cross, cross, star].forEach((ns, s) => ns.forEach((n) => d.push(card(s, n))));
  while (d.length < 54) d.push(card(5, WHOT));
  return d;
}

export const handTotal = (cards: number[]) => cards.reduce((a, c) => a + num(c), 0);

export const cardName = (c: number) =>
  num(c) === WHOT ? "Whot 20" : `${SHAPE_LABEL[shape(c)]} ${num(c)}`;

/** The House's move: hurt first, then keep shapes it holds most, Whot last. */
export function houseMove(hand: number[], top: number, called: number, theirCount: number):
  | { kind: "play"; index: number; called: number }
  | { kind: "draw" } {
  const shapesHeld = [0, 0, 0, 0, 0];
  hand.forEach((c) => shape(c) < 5 && shapesHeld[shape(c)]++);
  const best = shapesHeld.indexOf(Math.max(...shapesHeld));
  const legal = hand.map((c, i) => ({ c, i })).filter(({ c }) => canPlay(c, top, called) && num(c) !== WHOT);
  const score = (c: number) => {
    const n = num(c);
    let s = shapesHeld[shape(c)];
    if (n === 5) s += 30;
    else if (n === 2) s += 25;
    else if (n === 14) s += 15;
    else if (n === 1 || n === 8) s += 10;
    if (theirCount <= 2 && forcedPicks(n) > 0) s += 30;
    return s + n / 100;
  };
  legal.sort((a, b) => score(b.c) - score(a.c));
  if (legal.length) return { kind: "play", index: legal[0].i, called: NONE };
  const w = hand.findIndex((c) => num(c) === WHOT);
  if (w >= 0) {
    const rest = hand.filter((_, i) => i !== w);
    const held = [0, 0, 0, 0, 0];
    rest.forEach((c) => shape(c) < 5 && held[shape(c)]++);
    const pick = rest.length ? held.indexOf(Math.max(...held)) : best;
    return { kind: "play", index: w, called: pick };
  }
  return { kind: "draw" };
}

/** The House's answer to a cash-out offer. Accepts when its share beats its odds. */
export function houseAccepts(houseGets: number, pot: number, houseStake: number, houseCount: number, theirCount: number) {
  // The House takes a deal when its share beats its own seat quote by 5%.
  return houseGets >= seatValue(pot, houseStake, houseCount, theirCount) * 1.05;
}

/** The live quote for a seat: half the SOL the seat holds right now, half the
 *  pot times its chance of going out first (judged by who holds fewer cards).
 *  Forced picks move the first half, every card played moves the second.
 *  The House prices cash-outs with this same quote. */
export function seatValue(pot: number, myStake: number, myCount: number, oppCount: number) {
  const odds = myCount + oppCount === 0 ? 0.5 : oppCount / (myCount + oppCount);
  return 0.5 * myStake + 0.5 * pot * odds;
}
