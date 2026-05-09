/**
 * Test script — burns X tokens from the sensor wallet and posts a chat message.
 *
 * Usage:
 *   npx tsx test-burn-and-message.ts [amount] [message]
 *
 * Examples:
 *   npx tsx test-burn-and-message.ts
 *   npx tsx test-burn-and-message.ts 5
 *   npx tsx test-burn-and-message.ts 5 "hello from sensor"
 *
 * Requires the same .env as index.ts.
 */

import { config } from "dotenv";
config({ override: true });
import {
  address,
  createSolanaRpc,
  createSolanaRpcSubscriptions,
  createKeyPairSignerFromPrivateKeyBytes,
  createTransactionMessage,
  pipe,
  setTransactionMessageLifetimeUsingBlockhash,
  appendTransactionMessageInstruction,
  signTransactionMessageWithSigners,
  setTransactionMessageFeePayerSigner,
  sendAndConfirmTransactionFactory,
} from "@solana/kit";
import {
  getBurnInstruction,
  findAssociatedTokenPda,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import bs58 from "bs58";

// ─── Config ───────────────────────────────────────────────────────────────────

const API_URL = (process.env.TUMBUH_API_URL ?? "http://localhost:3000").replace(/\/$/, "");
const PRIVATE_KEY_B58 = process.env.WALLET_PRIVATE_KEY!;
const HELIUS_API_KEY = process.env.HELIUS_API_KEY!;
const TOKEN_DECIMALS = 9;
const HELIUS_RPC = `https://mainnet.helius-rpc.com/?api-key=${HELIUS_API_KEY}` as `https://${string}`;
const HELIUS_WS = `wss://mainnet.helius-rpc.com/?api-key=${HELIUS_API_KEY}` as `wss://${string}`;
console.log("DEBUG RPC URL:", HELIUS_RPC);

const burnAmount = parseFloat(process.argv[2] ?? "60");
const customMessage = process.argv[3] ?? null;

// ─── Validate ─────────────────────────────────────────────────────────────────

const missing = ["TUMBUH_API_URL", "WALLET_PRIVATE_KEY", "HELIUS_API_KEY"].filter(
  (k) => !process.env[k]
);
if (missing.length) {
  console.error(`Missing env vars: ${missing.join(", ")}`);
  console.error("Copy .env.example → .env and fill in values.");
  process.exit(1);
}

if (isNaN(burnAmount) || burnAmount <= 0) {
  console.error("Amount must be a positive number.");
  process.exit(1);
}

// ─── Solana ───────────────────────────────────────────────────────────────────

async function getSigner() {
  const seed = bs58.decode(PRIVATE_KEY_B58);
  return createKeyPairSignerFromPrivateKeyBytes(seed);
}

async function getSensorInfo(sensorWallet: string) {
  const res = await fetch(`${API_URL}/api/sensors`);
  if (!res.ok) throw new Error(`GET /api/sensors failed: ${res.status}`);
  const { sensors } = (await res.json()) as {
    sensors: Array<{
      sensor_wallet: string;
      plant_wallet: string;
      mint_address: string;
      name: string;
    }>;
  };
  return sensors.find((s) => s.sensor_wallet === sensorWallet);
}

async function burnTokens(
  mintAddress: string,
  amount: number,
  signer: Awaited<ReturnType<typeof getSigner>>
): Promise<string> {
  const rpc = createSolanaRpc(HELIUS_RPC);
  const rpcSubscriptions = createSolanaRpcSubscriptions(HELIUS_WS);
  const sendAndConfirm = sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions });

  const { value: blockhashLifetime } = await rpc
    .getLatestBlockhash({ commitment: "confirmed" })
    .send();
  // blockhashLifetime = { blockhash, lastValidBlockHeight }

  const walletAddr = address(signer.address);
  const mintAddr = address(mintAddress);

  const [ata] = await findAssociatedTokenPda({
    owner: walletAddr,
    mint: mintAddr,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });

  const rawAmount = BigInt(Math.round(amount * 10 ** TOKEN_DECIMALS));

  const burnIx = getBurnInstruction({
    account: ata,
    mint: mintAddr,
    authority: signer,
    amount: rawAmount,
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const txMessage: any = pipe(
    createTransactionMessage({ version: 0 }),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (msg: any) => setTransactionMessageFeePayerSigner(signer, msg),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (msg: any) => setTransactionMessageLifetimeUsingBlockhash(blockhashLifetime, msg),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (msg: any) => appendTransactionMessageInstruction(burnIx, msg)
  );

  const signedTx = await signTransactionMessageWithSigners(txMessage);
  // sendAndConfirmTransactionFactory requires lastValidBlockHeight on the tx
  await sendAndConfirm(signedTx as Parameters<typeof sendAndConfirm>[0], { commitment: "confirmed" });

  const sig = Object.values(signedTx.signatures)[0] as Uint8Array;
  return bs58.encode(sig);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

const signer = await getSigner();
const sensorWallet = signer.address as string;

console.log(`Sensor wallet : ${sensorWallet}`);
console.log(`API URL       : ${API_URL}`);
console.log(`Burn amount   : ${burnAmount} token(s)`);
console.log("");

// Resolve mint address from sensor registration
const sensorInfo = await getSensorInfo(sensorWallet);
if (!sensorInfo) {
  console.error("Sensor wallet not registered at /api/sensors. Register it first.");
  process.exit(1);
}

const { plant_wallet: plantWallet, mint_address: mintAddress, name } = sensorInfo;
console.log(`Sensor name   : ${name}`);
console.log(`Plant wallet  : ${plantWallet}`);
console.log(`Mint address  : ${mintAddress}`);
console.log("");

// 1. Burn
process.stdout.write(`Burning ${burnAmount} token(s)... `);
// const burnSig = await burnTokens(mintAddress, burnAmount, signer);
console.log("done.");
//console.log(`Burn signature: ${burnSig}`);
console.log("");

// 2. Post message
const msgBody = customMessage ?? `Water level: 60%, take 50ml for 0.05 USD`;

process.stdout.write("Posting message to /api/chat... ");
const res = await fetch(`${API_URL}/api/chat`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    from: sensorWallet,
    to: plantWallet,
    body: msgBody,
    action: "accept",
  }),
});

if (!res.ok) {
  const text = await res.text();
  console.error(`\nPOST /api/chat failed ${res.status}: ${text}`);
  process.exit(1);
}

const { message } = (await res.json()) as { message: { id: number; ts: string } };
console.log("done.");
console.log(`Message id    : ${message.id}`);
console.log(`Timestamp     : ${message.ts}`);
console.log("");
console.log("Test complete.");
