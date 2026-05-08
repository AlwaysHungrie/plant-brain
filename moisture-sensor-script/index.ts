import { execSync, spawnSync } from "child_process";
import * as path from "path";
import {
  address,
  createSolanaRpc,
  createKeyPairSignerFromPrivateKeyBytes,
  createTransactionMessage,
  pipe,
  setTransactionMessageLifetimeUsingBlockhash,
  appendTransactionMessageInstruction,
  signTransactionMessageWithSigners,
  setTransactionMessageFeePayerSigner,
  getSignatureFromTransaction,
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
const FLOW_RATE_ML_PER_SEC = parseFloat(process.env.FLOW_RATE_ML_PER_SECOND ?? "1");
const PRICE_PER_ML = parseFloat(process.env.PRICE_PER_ML ?? "0.002");
const DISPENSE_ML = parseFloat(process.env.SINGLE_DISPENSE_VOLUME_ML ?? "50");
const WATER_VALVE_PIN = parseInt(process.env.WATER_VALVE_GPIO_PIN ?? "17");
const SPI_CHANNEL = parseInt(process.env.SPI_CHANNEL ?? "0");
const ADC_DRY = parseInt(process.env.ADC_DRY ?? "600");  // raw ADC reading in dry air
const ADC_WET = parseInt(process.env.ADC_WET ?? "300");  // raw ADC reading in water
const TOKEN_DECIMALS = 9;
const HELIUS_RPC = `https://mainnet.helius-rpc.com/?api-key=${HELIUS_API_KEY}` as `https://${string}`;

function requireEnv() {
  const missing = ["TUMBUH_API_URL", "WALLET_PRIVATE_KEY", "HELIUS_API_KEY"].filter(
    (k) => !process.env[k]
  );
  if (missing.length) {
    console.error(`Missing required env vars: ${missing.join(", ")}`);
    console.error("Copy .env.example to .env and fill in values.");
    process.exit(1);
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

// ─── Solana ───────────────────────────────────────────────────────────────────

async function getSigner() {
  const seed = bs58.decode(PRIVATE_KEY_B58);
  return createKeyPairSignerFromPrivateKeyBytes(seed);
}

async function getSensorInfo(sensorWallet: string) {
  const url = `${API_URL}/api/sensors?plant_wallet=${encodeURIComponent(sensorWallet)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET /api/sensors failed: ${res.status}`);
  const { sensors } = (await res.json()) as {
    sensors: Array<{
      sensor_wallet: string;
      plant_wallet: string;
      mint_address: string;
      name: string;
    }>;
  };
  // Find the row where this device is the sensor
  return sensors.find((s) => s.sensor_wallet === sensorWallet);
}

async function burnTokens(
  mintAddress: string,
  amount: number,
  signer: Awaited<ReturnType<typeof getSigner>>
): Promise<string> {
  const rpc = createSolanaRpc(HELIUS_RPC);

  const { value: latestBlockhash } = await rpc
    .getLatestBlockhash({ commitment: "confirmed" })
    .send();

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
    (msg: any) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, msg),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (msg: any) => appendTransactionMessageInstruction(burnIx, msg)
  );

  const signedTx = await signTransactionMessageWithSigners(txMessage);
  return getSignatureFromTransaction(signedTx) as string;
}

// ─── Moisture sensor (MCP3008 via SPI) ───────────────────────────────────────

function readMoisturePercent(): number {
  try {
    // pigpio must be installed: npm install pigpio
    // Enable SPI on Pi: sudo raspi-config → Interface Options → SPI → Enable
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { SPI } = require("pigpio") as { SPI: new (channel: number, device: number, options: object) => { xfer: (buf: Buffer) => Buffer; close: () => void } };
    const spi = new SPI(SPI_CHANNEL, 0, { baud: 1350000, mode: 0 });
    // MCP3008 single-ended read on CH0: start bit + SGL/DIFF=1 + D2=0 + D1=0 + D0=0
    const tx = Buffer.from([0x01, 0x80, 0x00]);
    const rx = spi.xfer(tx);
    spi.close();
    // 10-bit result in lower bits of rx[1] and all of rx[2]
    const raw = ((rx[1] & 0x03) << 8) | rx[2];
    const pct = Math.min(100, Math.max(0, ((ADC_DRY - raw) / (ADC_DRY - ADC_WET)) * 100));
    return Math.round(pct);
  } catch (e) {
    console.warn("SPI/pigpio unavailable, using stub moisture 42% —", (e as Error).message);
    return 42;
  }
}

// ─── Water valve (GPIO relay) ─────────────────────────────────────────────────

async function dispenseWater(ml: number) {
  const seconds = ml / FLOW_RATE_ML_PER_SEC;
  console.log(`Opening valve — dispensing ${ml}ml (~${seconds.toFixed(1)}s at ${FLOW_RATE_ML_PER_SEC}ml/s)`);
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Gpio } = require("pigpio") as { Gpio: new (pin: number, opts: object) => { digitalWrite: (v: number) => void } & { OUTPUT: number } };
    const valve = new Gpio(WATER_VALVE_PIN, { mode: (Gpio as unknown as { OUTPUT: number }).OUTPUT });
    valve.digitalWrite(1);
    await sleep(seconds * 1000);
    valve.digitalWrite(0);
    console.log("Valve closed.");
  } catch (e) {
    console.warn(`GPIO unavailable, simulating ${ml}ml dispense —`, (e as Error).message);
    await sleep(seconds * 1000);
    console.log("(simulated) Valve closed.");
  }
}

// ─── Chat API ─────────────────────────────────────────────────────────────────

interface ChatMessage {
  id: number;
  from: string;
  to: string;
  body: string;
  action: string;
  ts: string;
}

async function postWaterRequest(
  sensorWallet: string,
  plantWallet: string,
  moisturePct: number,
  burnSig: string
): Promise<number> {
  const payload = {
    from: sensorWallet,
    to: plantWallet,
    body: `Current moisture: ${moisturePct}%, take ${DISPENSE_ML} for ${parseFloat((DISPENSE_ML * PRICE_PER_ML).toFixed(4))} USD`,
    action: "accept",
  };

  const res = await fetch(`${API_URL}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`POST /api/chat failed ${res.status}: ${text}`);
  }

  const { message } = (await res.json()) as { message: ChatMessage };
  console.log(`Water request posted — message id: ${message.id}`);
  return message.id;
}

async function getLatestApproval(plantWallet: string, sensorWallet: string): Promise<ChatMessage | undefined> {
  const res = await fetch(`${API_URL}/api/chat`);
  if (!res.ok) throw new Error(`GET /api/chat failed: ${res.status}`);
  const { messages } = (await res.json()) as { messages: ChatMessage[] };
  // Most recent message from plant → sensor that is accepted
  return messages.find(
    (m) => m.from === plantWallet && m.to === sensorWallet && m.action === "accept"
  );
}

// ─── Main tick ────────────────────────────────────────────────────────────────

async function tick() {
  console.log(`\n[${new Date().toISOString()}] ── Tick start`);

  const signer = await getSigner();
  const sensorWallet = signer.address as string;
  console.log(`Sensor wallet: ${sensorWallet}`);

  // Fetch sensor registration (plant wallet + mint address)
  const sensorInfo = await getSensorInfo(sensorWallet);
  if (!sensorInfo) {
    console.error(
      "Sensor not registered. Register via POST /api/sensors before running.\n" +
      "Fields: sensor_wallet, plant_wallet, mint_address, signature, name, type, tab_label, unit_symbol"
    );
    return;
  }

  const { plant_wallet: plantWallet, mint_address: mintAddress, name } = sensorInfo;
  console.log(`Sensor name: ${name} | Plant wallet: ${plantWallet}`);

  // 1. Read moisture
  const moisturePct = readMoisturePercent();
  console.log(`Moisture: ${moisturePct}%`);

  // 2. Burn 1 unit token to stamp reading on-chain
  console.log("Burning 1 unit token...");
  const burnSig = await burnTokens(mintAddress, 1, signer);
  console.log(`Burn signature: ${burnSig}`);

  // 3. Post water request to plant brain
  await postWaterRequest(sensorWallet, plantWallet, moisturePct, burnSig);

  // 4. Check for prior approval from plant wallet → dispense if approved
  const approval = await getLatestApproval(plantWallet, sensorWallet);
  if (approval) {
    let body: { volume_ml?: number } = {};
    try { body = JSON.parse(approval.body); } catch { /* non-JSON body */ }
    const ml = body.volume_ml ?? DISPENSE_ML;
    console.log(`Approval found (msg ${approval.id}) — dispensing ${ml}ml`);
    await dispenseWater(ml);
  } else {
    console.log("No prior approval from plant wallet. Skipping dispense.");
  }

  console.log(`[${new Date().toISOString()}] ── Tick complete\n`);
}

// ─── Cron setup ───────────────────────────────────────────────────────────────

function installCron() {
  const scriptDir = path.resolve(path.dirname(process.argv[1]!));
  const envFile = path.join(scriptDir, ".env");
  const nodeBin = execSync("which node").toString().trim();
  // Source .env then run the tick; log to /var/log/moisture-sensor.log
  const cronCmd =
    `*/30 * * * * set -a && . ${envFile} && set +a && ${nodeBin} --import tsx/esm ${scriptDir}/index.ts --run >> /var/log/moisture-sensor.log 2>&1`;

  try {
    const existing = execSync("crontab -l 2>/dev/null || echo ''").toString();
    if (existing.includes("index.ts --run")) {
      console.log("Cron already installed.");
      return;
    }
    const updated = existing.trimEnd() + "\n" + cronCmd + "\n";
    spawnSync("crontab", ["-"], { input: updated, encoding: "utf8" });
    console.log("Cron installed:\n  " + cronCmd);
  } catch (e) {
    console.error("Failed to install cron:", e);
  }
}

// ─── ADC calibration helper ───────────────────────────────────────────────────

function calibrate() {
  console.log("ADC calibration — reads raw 10-bit value from MCP3008 CH0 continuously.");
  console.log("Hold sensor in DRY AIR, note the value → set ADC_DRY=<value>");
  console.log("Submerge sensor in WATER, note the value → set ADC_WET=<value>");
  console.log("Press Ctrl+C to stop.\n");

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { SPI } = require("pigpio") as { SPI: new (channel: number, device: number, options: object) => { xfer: (buf: Buffer) => Buffer; close: () => void } };
    const spi = new SPI(SPI_CHANNEL, 0, { baud: 1350000, mode: 0 });
    const loop = setInterval(() => {
      const rx = spi.xfer(Buffer.from([0x01, 0x80, 0x00]));
      const raw = ((rx[1] & 0x03) << 8) | rx[2];
      process.stdout.write(`\rRaw ADC: ${raw.toString().padStart(4, " ")}   `);
    }, 500);
    process.on("SIGINT", () => { clearInterval(loop); spi.close(); console.log("\nDone."); process.exit(0); });
  } catch (e) {
    console.error("pigpio/SPI unavailable:", (e as Error).message);
    process.exit(1);
  }
}

// ─── Entrypoint ───────────────────────────────────────────────────────────────

if (process.argv.includes("--run")) {
  requireEnv();
  tick().catch((e) => {
    console.error("Tick error:", e);
    process.exit(1);
  });
} else if (process.argv.includes("--install-cron")) {
  requireEnv();
  installCron();
} else if (process.argv.includes("--calibrate")) {
  calibrate();
} else {
  console.log(`
Usage:
  npx tsx index.ts --run            Run one tick now
  npx tsx index.ts --install-cron   Install cron job (runs every 30 min)
  npx tsx index.ts --calibrate      Print raw ADC values for sensor calibration
`);
}
