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
  const r = (await wal.provider.connect()) as { publicKey?: PublicKey } | boolean | undefined;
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
