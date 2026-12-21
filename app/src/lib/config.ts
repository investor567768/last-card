import { PublicKey } from "@solana/web3.js";
import rawIdl from "../idl/lastcard.json";

const env = import.meta.env;

export const PROGRAM_ID = new PublicKey(env.VITE_PROGRAM_ID || rawIdl.address);

// Solana devnet (base layer) and MagicBlock's private (TEE) ephemeral rollup.
export const BASE_ENDPOINT: string = env.VITE_BASE_ENDPOINT || "https://rpc.magicblock.app/devnet";
export const TEE_ENDPOINT: string = env.VITE_TEE_ENDPOINT || "https://devnet-tee.magicblock.app";
export const TEE_WS_ENDPOINT: string = TEE_ENDPOINT.replace(/^http/, "ws");
export const TEE_VALIDATOR = new PublicKey(env.VITE_VALIDATOR || "MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo");

// VRF queue that lives inside the ephemeral rollup.
export const VRF_EPHEMERAL_QUEUE = new PublicKey("5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc");
export const EPHEMERAL_VAULT = new PublicKey("MagicVau1t999999999999999999999999999999999");

export const SEEDS = { table: "table", deck: "deck", hand: "hand", vault: "vault" };

// Devnet test SOL only.
export const STAKE_SOL = 0.05; // each seat
export const HOUSE_FUND_SOL = 1; // what the house wallet should hold
export const PLAYER_TOPUP_SOL = 0.12; // the house tops the player up to this

export const PHASE = { LOBBY: 0, SHUFFLING: 1, PLAY: 2, DONE: 3, SETTLED: 4 } as const;
export const ENDED = { EMPTY_HAND: 1, MARKET: 2, DEAL: 3 } as const;
export const EVENT = { PLAY: 1, DRAW: 2, OFFER: 3, REJECT: 4, DEAL: 5, DEALT: 6 } as const;

export const explorerTx = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
export const explorerAddr = (a: string) => `https://explorer.solana.com/address/${a}?cluster=devnet`;
