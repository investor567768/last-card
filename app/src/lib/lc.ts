import * as anchor from "@coral-xyz/anchor";
import { BN, Program, Idl } from "@coral-xyz/anchor";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import * as nacl from "tweetnacl";
import {
  getAuthToken,
  permissionPdaFromAccount,
  PERMISSION_PROGRAM_ID,
  MAGIC_PROGRAM_ID,
} from "@magicblock-labs/ephemeral-rollups-sdk";
import rawIdl from "../idl/lastcard.json";
import {
  BASE_ENDPOINT,
  TEE_ENDPOINT,
  TEE_WS_ENDPOINT,
  TEE_VALIDATOR,
  PROGRAM_ID,
  SEEDS,
  VRF_EPHEMERAL_QUEUE,
  EPHEMERAL_VAULT,
} from "./config";

export const sol = (l: number | BN) => (typeof l === "number" ? l : l.toNumber()) / LAMPORTS_PER_SOL;
export const lamports = (s: number) => new BN(Math.round(s * LAMPORTS_PER_SOL));

export interface TableState {
  gameId: BN;
  host: PublicKey;
  seats: PublicKey[];
  stake: BN;
  slice: BN;
  phase: number;
  turn: number;
  top: number;
  called: number;
  counts: number[];
  deckLeft: number;
  balances: BN[];
  payouts: BN[];
  offerBy: number;
  offerAmount: BN;
  winner: number;
  endReason: number;
  shuffleSource: number;
  sealed: number;
  moves: number;
  lastSeat: number;
  lastKind: number;
  lastCard: number;
  lastCount: number;
}

export interface HandState {
  gameId: BN;
  seat: number;
  cards: number[];
  count: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const idl = { ...(rawIdl as object), address: PROGRAM_ID.toBase58() } as Idl;

const walletFrom = (kp: Keypair) => ({
  publicKey: kp.publicKey,
  async signTransaction<T>(tx: T): Promise<T> {
    (tx as Transaction).partialSign(kp);
    return tx;
  },
  async signAllTransactions<T>(txs: T[]): Promise<T[]> {
    txs.forEach((t) => (t as Transaction).partialSign(kp));
    return txs;
  },
});

const le = (id: BN) => id.toArrayLike(Buffer, "le", 8);
const pda = (seeds: (Buffer | Uint8Array)[]) => PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0];
export const tablePda = (id: BN) => pda([Buffer.from(SEEDS.table), le(id)]);
export const deckPda = (id: BN) => pda([Buffer.from(SEEDS.deck), le(id)]);
export const handPda = (id: BN, seat: number) => pda([Buffer.from(SEEDS.hand), le(id), Buffer.from([seat])]);
export const vaultPda = (id: BN) => pda([Buffer.from(SEEDS.vault), le(id)]);
const writable = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true });

/** One client per seat: a base-layer connection plus its own TEE auth token. */
export class LcClient {
  readonly kp: Keypair;
  readonly base: Connection;
  readonly program: Program;
  private tee: Connection | null = null;
  private teeExpiry = 0;

  constructor(kp: Keypair) {
    this.kp = kp;
    this.base = new Connection(BASE_ENDPOINT, "confirmed");
    const provider = new anchor.AnchorProvider(this.base, walletFrom(kp) as unknown as anchor.Wallet, {
      commitment: "confirmed",
    });
    this.program = new Program(idl, provider);
  }

  get pk() {
    return this.kp.publicKey;
  }

  /** A connection to the private rollup, signed in as this wallet. */
  async teeConn(): Promise<Connection> {
    if (this.tee && Date.now() < this.teeExpiry - 60_000) return this.tee;
    const key = `lastcard-tee-${this.pk.toBase58()}`;
    let auth: { token: string; expiresAt: number } | null = null;
    try {
      const c = localStorage.getItem(key);
      if (c) auth = JSON.parse(c);
    } catch {
      auth = null;
    }
    const expMs = (a: { expiresAt: number }) => (a.expiresAt > 1e12 ? a.expiresAt : a.expiresAt * 1000);
    if (!auth || expMs(auth) - Date.now() < 60_000) {
      auth = await getAuthToken(TEE_ENDPOINT, this.pk, (m) =>
        Promise.resolve(nacl.sign.detached(m, this.kp.secretKey)),
      );
      try {
        localStorage.setItem(key, JSON.stringify(auth));
      } catch {
        /* ignore */
      }
    }
    this.tee = new Connection(`${TEE_ENDPOINT.replace(/\/$/, "")}?token=${auth.token}`, {
      wsEndpoint: `${TEE_WS_ENDPOINT.replace(/\/$/, "")}?token=${auth.token}`,
      commitment: "confirmed",
    });
    this.teeExpiry = expMs(auth);
    return this.tee;
  }

  private async sendBase(ixs: TransactionInstruction[]) {
    const tx = new Transaction().add(...ixs);
    tx.feePayer = this.pk;
    return sendAndConfirmTransaction(this.base, tx, [this.kp], { commitment: "confirmed" });
  }

  private async sendEr(ixs: TransactionInstruction[]) {
    const conn = await this.teeConn();
    const tx = new Transaction().add(...ixs);
    tx.feePayer = this.pk;
    tx.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
    return sendAndConfirmTransaction(conn, tx, [this.kp], { skipPreflight: true, commitment: "confirmed" });
  }

  // ------------------------------------------------------------ base layer

  async fund(to: PublicKey, amount: BN) {
    return this.sendBase([SystemProgram.transfer({ fromPubkey: this.pk, toPubkey: to, lamports: amount.toNumber() })]);
  }

  async createTable(id: BN, stake: BN) {
    const ix = await this.program.methods
      .createTable(id, stake)
      .accountsPartial({
        table: tablePda(id),
        deck: deckPda(id),
        hand0: handPda(id, 0),
        hand1: handPda(id, 1),
        vault: vaultPda(id),
        host: this.pk,
      })
      .instruction();
    return this.sendBase([ix]);
  }

  /** Open the table and seat the guest in ONE transaction, signed by both. */
  async createAndJoin(id: BN, stake: BN, guest: LcClient) {
    const create = await this.program.methods
      .createTable(id, stake)
      .accountsPartial({
        table: tablePda(id),
        deck: deckPda(id),
        hand0: handPda(id, 0),
        hand1: handPda(id, 1),
        vault: vaultPda(id),
        host: this.pk,
      })
      .instruction();
    const join = await guest.program.methods
      .join()
      .accountsPartial({ table: tablePda(id), vault: vaultPda(id), signer: guest.pk })
      .instruction();
    const tx = new Transaction().add(create, join);
    tx.feePayer = this.pk;
    return sendAndConfirmTransaction(this.base, tx, [this.kp, guest.kp], { commitment: "confirmed" });
  }

  async join(id: BN) {
    const ix = await this.program.methods
      .join()
      .accountsPartial({ table: tablePda(id), vault: vaultPda(id), signer: this.pk })
      .instruction();
    return this.sendBase([ix]);
  }

  /** Delegate the table, the deck and both hands to the private (TEE) rollup. */
  async delegateAll(id: BN) {
    const del = (target: object, p: PublicKey) =>
      this.program.methods.delegatePda(target).accountsPartial({ payer: this.pk, validator: TEE_VALIDATOR, pda: p }).instruction();
    // Only delegate what is still on the base layer, so a retry never repeats one.
    const all: [object, PublicKey][] = [
      [{ table: { gameId: id } }, tablePda(id)],
      [{ deck: { gameId: id } }, deckPda(id)],
      [{ hand: { gameId: id, seat: 0 } }, handPda(id, 0)],
      [{ hand: { gameId: id, seat: 1 } }, handPda(id, 1)],
    ];
    const pending = async () => {
      const left: [object, PublicKey][] = [];
      for (const a of all) if (await this.isOnBase(a[1])) left.push(a);
      return left;
    };
    let left = await pending();
    if (!left.length) return ["", ""];
    // One transaction when it fits (faster); one by one otherwise.
    try {
      const one = await this.sendBase(await Promise.all(left.map(([t, p]) => del(t, p))));
      return [one, one];
    } catch {
      /* fall back below */
    }
    left = await pending();
    let last = "";
    for (const [t, p] of left) last = await this.sendBase([await del(t, p)]);
    return [last, last];
  }

  async settle(id: BN, t: TableState) {
    const ix = await this.program.methods
      .settle()
      .accountsPartial({ table: tablePda(id), vault: vaultPda(id), seat0: t.seats[0], seat1: t.seats[1], payer: this.pk })
      .instruction();
    return this.sendBase([ix]);
  }

  // ------------------------------------------------------ ephemeral rollup

  async waitOnEr(p: PublicKey, timeoutMs = 30_000) {
    const conn = await this.teeConn();
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const info = await conn.getAccountInfo(p).catch(() => null);
      if (info) return;
      await sleep(400);
    }
    throw new Error("Account did not appear on the rollup in time");
  }

  /** Seal the deck (no members) and each hand (only its seat). */
  async sealAll(id: BN) {
    await this.waitOnEr(handPda(id, 1));
    const fixed = {
      payer: this.pk,
      permissionProgram: PERMISSION_PROGRAM_ID,
      ephemeralVault: EPHEMERAL_VAULT,
      magicProgram: MAGIC_PROGRAM_ID,
    };
    const deckIx = await this.program.methods
      .sealDeck()
      .accountsPartial({ table: tablePda(id), deck: deckPda(id), permission: permissionPdaFromAccount(deckPda(id)), ...fixed })
      .instruction();
    const handIx = (s: number) =>
      this.program.methods
        .sealHand(s)
        .accountsPartial({ table: tablePda(id), hand: handPda(id, s), permission: permissionPdaFromAccount(handPda(id, s)), ...fixed })
        .instruction();
    // Only seal what is not sealed yet, so a retry never re-seals (that fails on chain).
    const sealedNow = async () => (await this.fetchTable(id))?.table.sealed ?? 0;
    const missing = async () => {
      const m = await sealedNow();
      const out = [];
      if (!(m & 1)) out.push(deckIx);
      if (!(m & 2)) out.push(await handIx(0));
      if (!(m & 4)) out.push(await handIx(1));
      return out;
    };
    const waitSealed = async (ms: number) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if ((await sealedNow()) === 7) return true;
        await sleep(400);
      }
      return false;
    };
    let todo = await missing();
    if (!todo.length) return [];
    // One rollup transaction when it fits (faster).
    try {
      const one = await this.sendEr(todo);
      if (await waitSealed(6000)) return [one];
    } catch {
      /* fall back below */
    }
    // One at a time, re-checking first.
    const sigs: string[] = [];
    todo = await missing();
    for (const ix of todo) sigs.push(await this.sendEr([ix]));
    if (!(await waitSealed(8000))) throw new Error("Sealing did not finish in time");
    return sigs;
  }

  async requestShuffle(id: BN) {
    const ix = await this.program.methods
      .requestShuffle(Math.floor(Math.random() * 255))
      .accountsPartial({ payer: this.pk, table: tablePda(id), oracleQueue: VRF_EPHEMERAL_QUEUE })
      .instruction();
    return this.sendEr([ix]);
  }

  async shuffleBackup(id: BN) {
    const ix = await this.program.methods
      .shuffleBackup()
      .accountsPartial({ table: tablePda(id), host: this.pk })
      .remainingAccounts([writable(deckPda(id)), writable(handPda(id, 0)), writable(handPda(id, 1))])
      .instruction();
    return this.sendEr([ix]);
  }

  private moveAccounts(id: BN, seat: number) {
    return {
      table: tablePda(id),
      deck: deckPda(id),
      myHand: handPda(id, seat),
      otherHand: handPda(id, 1 - seat),
      signer: this.pk,
    };
  }

  async play(id: BN, seat: number, index: number, called: number) {
    const ix = await this.program.methods.play(index, called).accountsPartial(this.moveAccounts(id, seat)).instruction();
    return this.sendEr([ix]);
  }

  async draw(id: BN, seat: number) {
    const ix = await this.program.methods.draw().accountsPartial(this.moveAccounts(id, seat)).instruction();
    return this.sendEr([ix]);
  }

  async offer(id: BN, amount: BN) {
    const ix = await this.program.methods.offer(amount).accountsPartial({ table: tablePda(id), signer: this.pk }).instruction();
    return this.sendEr([ix]);
  }

  async respond(id: BN, accept: boolean) {
    const ix = await this.program.methods.respond(accept).accountsPartial({ table: tablePda(id), signer: this.pk }).instruction();
    return this.sendEr([ix]);
  }

  /** Commit everything back to Solana. After this both hands are public. */
  async finish(id: BN) {
    const ix = await this.program.methods
      .finish()
      .accountsPartial({ payer: this.pk, table: tablePda(id) })
      .remainingAccounts([writable(deckPda(id)), writable(handPda(id, 0)), writable(handPda(id, 1))])
      .instruction();
    return this.sendEr([ix]);
  }

  /** True once the account belongs to the delegation program (sent to the rollup). */
  async isDelegated(p: PublicKey) {
    const info = await this.base.getAccountInfo(p).catch(() => null);
    return !!info && !info.owner.equals(PROGRAM_ID);
  }

  async isOnBase(p: PublicKey) {
    const info = await this.base.getAccountInfo(p).catch(() => null);
    return !!info && info.owner.equals(PROGRAM_ID);
  }

  async waitOnBase(p: PublicKey, timeoutMs = 60_000) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (await this.isOnBase(p)) return;
      await sleep(1500);
    }
    throw new Error("The table did not come back to Solana in time");
  }

  // ------------------------------------------------------------------ reads

  private decodeTable(data: Buffer) {
    return this.program.coder.accounts.decode("table", data) as TableState;
  }

  /** Where the table lives now: the rollup while playing, Solana otherwise. */
  async fetchTable(id: BN): Promise<{ table: TableState; onEr: boolean } | null> {
    const b = await this.base.getAccountInfo(tablePda(id)).catch(() => null);
    if (b && b.owner.equals(PROGRAM_ID)) return { table: this.decodeTable(b.data), onEr: false };
    if (!b) return null;
    const conn = await this.teeConn();
    const e = await conn.getAccountInfo(tablePda(id)).catch(() => null);
    return e ? { table: this.decodeTable(e.data), onEr: true } : null;
  }

  /** Read a hand on the private rollup. The rollup only shows it to its own seat. */
  async readHand(id: BN, seat: number): Promise<number[] | null> {
    const conn = await this.teeConn();
    const info = await conn.getAccountInfo(handPda(id, seat)).catch(() => null);
    if (!info) return null;
    const h = this.program.coder.accounts.decode("hand", info.data) as HandState;
    return Array.from(h.cards).slice(0, h.count);
  }

  /** Read a hand from Solana once the game is over (both hands are public then). */
  async readHandBase(id: BN, seat: number): Promise<number[] | null> {
    const info = await this.base.getAccountInfo(handPda(id, seat)).catch(() => null);
    if (!info || !info.owner.equals(PROGRAM_ID)) return null;
    const h = this.program.coder.accounts.decode("hand", info.data) as HandState;
    return Array.from(h.cards).slice(0, h.count);
  }

  async balance() {
    return sol(await this.base.getBalance(this.pk).catch(() => 0));
  }
}
