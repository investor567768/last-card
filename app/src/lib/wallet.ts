// Connect a browser wallet (Phantom, Solflare, Backpack) without extra libraries.
// The wallet only signs money moves: funding your seat and nothing else. The game
// itself runs on a seat key in the page, so there are no pop-ups while you play.
import { Connection, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";

export interface InjectedWallet {
  name: string;
  provider: {
    publicKey?: PublicKey | null;
    connect: () => Promise<unknown>;
    disconnect?: () => Promise<void>;
    signTransaction: (tx: Transaction) => Promise<Transaction>;
  };
}

/** Every injected Solana wallet in this browser, best first. */
export function findWallets(): InjectedWallet[] {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const w = window as any;
  const out: InjectedWallet[] = standardWallets().map(fromStandard);
  const add = (name: string, p: unknown) => {
    if (p && typeof (p as { connect?: unknown }).connect === "function" && !out.some((o) => o.provider === p))
      out.push({ name, provider: p as InjectedWallet["provider"] });
  };
  add("Phantom", w.phantom?.solana);
  add("Solflare", w.solflare);
  add("Backpack", w.backpack?.solana ?? w.backpack);
  add(w.solana?.isPhantom ? "Phantom" : "Wallet", w.solana);
  return out;
}

export function findWallet(): InjectedWallet | null {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const w = window as any;
  if (w.phantom?.solana?.isPhantom) return { name: "Phantom", provider: w.phantom.solana };
  if (w.solflare?.isSolflare) return { name: "Solflare", provider: w.solflare };
  if (w.backpack?.solana) return { name: "Backpack", provider: w.backpack.solana };
  if (w.solana) return { name: "Wallet", provider: w.solana };
  return null;
}

export async function connectWallet(wal: InjectedWallet): Promise<PublicKey> {
  let r: { publicKey?: PublicKey } | boolean | undefined;
  try {
    r = (await wal.provider.connect()) as typeof r;
  } catch (e) {
    // some wallet versions need the explicit option
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    r = (await (wal.provider.connect as any)({ onlyIfTrusted: false }).catch(() => {
      throw e;
    })) as typeof r;
  }
  const pk = (r && typeof r === "object" && r.publicKey) || wal.provider.publicKey;
  if (!pk) throw new Error("The wallet did not share an address.");
  return new PublicKey(pk.toString());
}

/** One approval in the wallet: move `lamports` from the wallet to `to`. */
export async function payFromWallet(wal: InjectedWallet, from: PublicKey, to: PublicKey, lamports: number, conn: Connection) {
  const tx = new Transaction().add(SystemProgram.transfer({ fromPubkey: from, toPubkey: to, lamports: Math.ceil(lamports) }));
  tx.feePayer = from;
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  const signed = await wal.provider.signTransaction(tx);
  const sig = await conn.sendRawTransaction(signed.serialize());
  await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  return sig;
}

/** Links that open this page inside a mobile wallet's own browser. */
export const walletBrowseLinks = () => {
  const url = encodeURIComponent(window.location.href);
  const ref = encodeURIComponent(window.location.origin);
  return {
    phantom: `https://phantom.app/ul/browse/${url}?ref=${ref}`,
    solflare: `https://solflare.com/ul/v1/browse/${url}?ref=${ref}`,
  };
};

// ---------------------------------------------------------------- Wallet Standard
// The newer way wallets announce themselves (Phantom, Solflare, Backpack all do).
// Used first; the older injected objects above are the fallback.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type StdWallet = any;
const std: StdWallet[] = [];
if (typeof window !== "undefined") {
  const api = {
    register: (...ws: StdWallet[]) => {
      ws.forEach((w) => !std.includes(w) && std.push(w));
      return () => undefined;
    },
  };
  window.addEventListener("wallet-standard:register-wallet", (e) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (e as any).detail?.(api);
  });
  try {
    window.dispatchEvent(Object.assign(new Event("wallet-standard:app-ready"), { detail: api }));
  } catch {
    /* ignore */
  }
}

export const standardWallets = () =>
  std.filter((w) => w?.features?.["standard:connect"] && w?.features?.["solana:signTransaction"] && (w.chains ?? []).some((c: string) => c.startsWith("solana:")));

/** Wrap a Wallet Standard wallet so the rest of the app can treat it like an injected one. */
export function fromStandard(w: StdWallet): InjectedWallet {
  let account: StdWallet = null;
  const provider: InjectedWallet["provider"] = {
    publicKey: null,
    async connect() {
      const r = await w.features["standard:connect"].connect();
      account = (r?.accounts ?? w.accounts)?.[0];
      if (!account) throw new Error("The wallet did not share an account.");
      provider.publicKey = new PublicKey(account.address);
      return { publicKey: provider.publicKey };
    },
    async disconnect() {
      await w.features["standard:disconnect"]?.disconnect?.();
    },
    async signTransaction(tx: Transaction) {
      const bytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
      const [out] = await w.features["solana:signTransaction"].signTransaction({ transaction: bytes, account, chain: "solana:devnet" });
      return Transaction.from(out.signedTransaction);
    },
  };
  return { name: w.name, provider };
}
