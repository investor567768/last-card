# Last Card

**Hidden hands. Real stakes. On MagicBlock.**

Last Card turns a two-player card table into a small market. Every seat has a live price. The cards are how you move it: a Pick Two knocks your rival's price down and moves real SOL to you, a Whot swings the table, and you can sell your seat to the other player at any moment. Each hand is a private position, sealed inside MagicBlock's Private Ephemeral Rollup, and the deck is dealt by MagicBlock VRF. Go out first and you take the whole table, paid automatically from an on-chain vault.

**Every hand is a position. Trade it.**

Built for **Solana Blitz v11 (MagicBlock): Play the Market, Entertainment Finance.**

- **Play:** https://playlastcard.vercel.app
- **Program (Solana devnet):** [`59rX5qHsD4UzhWnJVipZKXipP5GrYyfwEf3az5yXqXHU`](https://explorer.solana.com/address/59rX5qHsD4UzhWnJVipZKXipP5GrYyfwEf3az5yXqXHU?cluster=devnet)
- **Demo video:** _link added on submission_

## Judges: start here

1. **Play the computer (about 2 minutes, no wallet needed).** Open the site and click **Play the computer**. Nothing to install and nothing to fund: a shared demo wallet for the computer pays for the table and tops up your seat with devnet test SOL.
2. **See the privacy for yourself.** During a game, click **Try to see the computer's hand**. The page asks MagicBlock's private rollup for the computer's cards, signed in as your seat, and the rollup refuses.
3. **Watch the price move.** The market panel shows the live price of your seat and your opponent's, with a chart and a ticker tape. Play a **2 (Pick Two)**, **5 (Pick Three)** or **14 (General Market)**: the opponent picks cards, real SOL moves to you, and your seat's price jumps.
4. **Sell your seat.** The slider starts at a price the computer will accept (the page shows "the computer buys at X or less"). Click **Sell**: the computer buys, the game ends, and the vault pays the agreed split straight away.
5. **Bring your own wallet (optional).** Click **Connect wallet** (Phantom, Solflare or Backpack, set to devnet) and pick a bigger stake: up to 0.05 SOL against the computer, up to 0.25 SOL against a friend. Your wallet signs once to fund your seat, you play with no pop-ups, and **Send my SOL to my wallet** returns everything at the end.
6. **Challenge a friend.** Click **Challenge a friend** and send the short link. Your friend sees the stake, matches it and joins from their own browser. At 0.01 SOL the link carries their stake, so they need no wallet; above that, both connect a wallet. Each player's seat key stays in their own browser, so neither can read the other's hand.
7. **Check it on chain.** The activity panel links every Solana transaction (table, stakes, delegation, payout). After the game, both hands are committed back to Solana, where anyone can read them and confirm the result.

## The problem

Card games for money have always needed a trusted dealer. Online, that dealer is a server that can see every hand and controls the shuffle. Players simply have to believe the operator does not peek, stack the deck, or favour a player.

On a normal blockchain, the opposite problem appears: everything is public, so hidden hands are impossible, and every move costs a fee and waits for a block.

Last Card removes the dealer. The shuffle is verifiable randomness, the hands are readable only by their owners, the moves are instant and free, and the money is held and paid by a program that nobody controls.

## How to play

1. Both players stake the same amount: **0.01 SOL** by default, or up to 0.05 against the computer and 0.25 against a friend with a connected wallet (devnet test SOL). Five cards each.
2. Play a card that matches the top card's **shape or number**. If you cannot, **go to market** and pick one card.
3. Special cards:
   - **1 Hold On:** play again.
   - **2 Pick Two:** the opponent picks 2.
   - **5 Pick Three:** the opponent picks 3.
   - **8 Suspension:** the opponent misses a turn.
   - **14 General Market:** the opponent picks 1.
   - **20 Whot:** plays on anything, and you ask for a shape.
4. **Price shocks:** each card your opponent is forced to pick moves a tenth of the stake (**0.001 SOL** at the default stake) from their balance to yours, on chain.
5. **Seat price and selling:** each seat's price is half the SOL it holds plus half the table times its chance of going out first (judged by who holds fewer cards). At any time, offer to sell your seat ("I leave with X, you take the rest"). If the other side buys, the game ends and the vault pays immediately.
6. The first player to play their **last card** wins the pot. If the market runs out, the lower hand total wins.

The rules follow the classic shape-matching card game Whot (54 cards: circles, triangles, crosses, squares, stars and five Whot cards). The stakes, the forced-pick transfers, the live seat price and selling your seat are the new layer.

## How MagicBlock is used

- **Private Ephemeral Rollup (TEE).** The table, the deck and both hands are delegated to MagicBlock's TEE validator. Each hand is protected by its own ephemeral permission, and its only member is the player who holds it. The deck's permission has no members at all, so nobody can read the draw pile, not even the host. Only the program reads it, inside the rollup.
- **VRF.** The host requests randomness from the ephemeral VRF queue. The callback shuffles all 54 cards (Fisher-Yates), deals five to each hand and turns the first plain card. The table records whether VRF or the backup shuffle was used.
- **Ephemeral Rollup execution.** Every play, draw, offer and answer runs on the rollup, so it is instant and free.
- **Commit and undelegate.** When the game ends, the table, the deck and both hands are committed back to Solana in one intent. The hands then become public, so anyone can check the result.
- **Settlement on Solana.** The stakes sit in a vault PDA that is never delegated. `settle` pays each seat from the vault, according to the result written on the committed table.

## Architecture

**Accounts (PDAs, seeded by table id)**

- `table`: public game state (seats, stake, live balances, top card, called shape, counts, offer, result).
- `deck`: the 54-card draw pile. Private, with no members.
- `hand` × 2: each player's cards. Private, readable only by that seat.
- `vault`: system account holding both stakes. Never delegated.

**Instructions**

- Base layer: `create_table`, `join`, `delegate_pda`, `settle`.
- Private rollup: `seal_deck`, `seal_hand`, `request_shuffle`, `shuffle_callback`, `shuffle_backup`, `play`, `draw`, `offer`, `respond`, `finish`.

The program refuses to shuffle until the deck and both hands are sealed, so no card is ever readable by the wrong person. The rules (matching, special cards, forced picks and the stake transfer) are enforced on chain, and the program's unit tests cover the deck, the shuffle, matching and the special cards.

**Website:** React and Vite, `@coral-xyz/anchor`, `@magicblock-labs/ephemeral-rollups-sdk`, hosted on Vercel. Each browser keeps its own seat key, so moves need no wallet pop-ups. A shared demo wallet funds the computer and tops up visitors at the default stake. A connected wallet (Phantom, Solflare or Backpack) can fund your seat instead, and **Send my SOL to my wallet** returns it. To keep starts fast, the page prepares a sealed table in the background once you start looking around.

## Run it yourself

Program (Anchor 1.2.2, Solana CLI 4.x):

```
anchor build
anchor deploy --provider.cluster devnet
cargo test
```

Website:

```
cd app
npm install
npm run dev
```

Open `http://localhost:5173`. Add `?mock` to the address to play against an in-memory copy of the rules without devnet.

## Honest limitations

- **Devnet only.** All stakes are free test SOL. Real-money card games are regulated in many places, so a mainnet version would need licensing and compliance work first.
- **The demo wallet for the computer is shared and public.** Its devnet key is in the site's code so that visitors never need a faucet. Anyone could spend its test SOL; it holds devnet SOL only, and a real version would run the computer on a server.
- **The computer is a demo opponent.** Its wallet lives in the same browser as the player, so a determined player could read the computer's hand through the browser's developer tools. Games between two friends do not have this weakness, because each player's key stays in their own browser.
- **The invite link carries test SOL (default stake only).** At 0.01 SOL, the link contains a short code for a throwaway devnet wallet funded with 0.035 SOL. The friend's browser moves it to their own new seat key and joins with that, so the inviter never holds the friend's key. Above 0.01, the link carries nothing and the friend pays from their own wallet.
- **The seat price is a quote, not a contract.** Balances, forced-pick transfers, the sale and the payout are all on chain. The seat price shown on screen, and the computer's decision to buy a seat, are calculated in the page from that on-chain state.
- **The backup shuffle is not verifiable.** If VRF does not answer within 25 seconds, the host can shuffle from the rollup clock. The table shows which source was used.
- **Trust in the TEE.** Privacy relies on MagicBlock's TEE validator and its permission checks.
- **No timeouts yet.** If a player leaves mid-game, the table stays open.
- **No reshuffle.** When the market runs out, the game ends and the lower hand total wins.

## Next steps

- Turn timers and an automatic forfeit, so abandoned games pay out.
- Tables for three or four players.
- Tournaments and leaderboards.
- Hover details on every move in the price chart.
- A mainnet version, after legal and compliance review.

## Credits

No pre-existing code. The privacy and delegation patterns follow MagicBlock's documentation and public examples. The card rules are the traditional rules of Whot.
